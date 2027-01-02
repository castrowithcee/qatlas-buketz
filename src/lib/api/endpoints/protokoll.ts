import { z } from "zod";
import {
  AUDIT_ACTIONS,
  AUDIT_CHANNELS,
  AUDIT_KINDS,
  AUDIT_SEARCH_MAX_LENGTH,
} from "@/lib/audit";
import { AUDIT_RETENTION_MAX_MONTHS } from "@/lib/audit/retention";
import { versionField, type Endpoint } from "../contract";
import { anyOf } from "../params";
import { listQuery } from "../query";
import { nextCursor } from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";

/** The audit log of a workspace. */

const action = z.enum(AUDIT_ACTIONS).meta({
  description:
    "deleted, restored, moved, exported and shared are about contents, the others about the administration of the workspace. An export is told before its first byte leaves, so also one that broke off.",
});
const kind = z.enum(AUDIT_KINDS).meta({
  description:
    "comment is one on a task, entry_comment one on an entry of a base, file_version an earlier version of a file, audit_retention how long the audit log is kept, audit_alert from how many contents within ten minutes on the owners are told of it. member, invitation, role and group are a membership of the workspace, an open invitation to it, a role and a group. token is an API token or the connection of an assistant, told in every workspace that it reaches. webhook and automation are a webhook and a rule of a project or base. task_status, task_type, label, page_type and project_status are an entry of that catalog, with a place for one in a list that a project has for itself, status_list and type_list such a list of statuses or task types, synonym a group of words for the search, field a custom field: with a place for a field of one project and for how a project uses a field. workspace is the workspace itself, with settings whatever is set for it, project, teamspace and base that of the place. chat_channel is an open channel of the chat: private ones are never told, and a token is told of none. A change of access has the kind of what it is given in: project, teamspace, base, page or app. An export of a whole workspace is told by its projects, teamspaces and bases, an export of kind workspace is one that held none of them.",
});
const named = (what: string) =>
  z.object({
    id: z.uuid(),
    name: z.string(),
    deleted: z.boolean().meta({ description: `The ${what} is deleted.` }),
    workspaceAgent: z.literal(true).optional().meta({
      description:
        "An account of an agent of the workspace, which belongs to no person.",
    }),
  });
const actor = z
  .object({
    type: z.enum(["person", "token", "automation", "public", "system"]).meta({
      description:
        "token: an agent. automation: a rule. public: somebody without an account through a public app. system: Qatlas One itself, reason tells why, or cause in after of a webhook or rule that it halted.",
    }),
    account: named("account").nullable().meta({
      description:
        "For whom the token or the rule acted. null without an account.",
    }),
    token: named("token").nullable(),
    automation: z.object({ id: z.uuid().nullable() }).nullable().meta({
      description:
        "Its id is null when the rule is deleted or in a place that the account does not see.",
    }),
  })
  .meta({
    description:
      "Who acted. A person, each of its tokens and each of its rules are different ones. The name of a token is that of its agent at the time, other names are present ones. All are untrusted content.",
  });
const seenPlace = z.object({
  state: z.enum(["available", "trashed", "gone"]).meta({
    description:
      "gone: deleted for good, which only owners are told. Then kind and name are null.",
  }),
  id: z.uuid(),
  kind: z.enum(["project", "teamspace", "base"]).nullable(),
  name: z.string().nullable(),
});
const anyPlace = seenPlace.extend({
  state: z.enum(["available", "trashed", "gone", "hidden"]).meta({
    description:
      "gone: deleted for good, which only owners are told, kind and name are null. hidden: no permission, everything else is null.",
  }),
  id: z.uuid().nullable(),
});
const time = (what: string) =>
  z.string().meta({ description: `${what}, ISO 8601 in UTC.` });

const contentShape = {
  kind,
  final: z.boolean().meta({ description: "It cannot be restored." }),
  at: time("When it happened"),
  hidden: z.boolean().meta({
    description:
      "true: no permission. The account does not see the place, or the content is deleted for good and the account is no owner. id, titleId, title, version, contents and subject are null then, whether they are set or not.",
  }),
  gone: z.boolean().meta({
    description: "It is deleted for good by now, which only owners are told.",
  }),
  id: z.uuid().nullable(),
  titleId: z.uuid().nullable().meta({
    description:
      "What the title is of: the task or the entry that a comment was on, otherwise the content itself.",
  }),
  title: z.string().nullable().meta({
    description:
      "As it was then, up to 200 characters, of a token the name of its agent, of a webhook the host of its address. Untrusted content. null also for a rule and for an entry without a name.",
  }),
  version: z.int().nullable().meta({
    description: "The number of an earlier version of a file.",
  }),
  contents: z.int().nullable().meta({
    description:
      "How much was in a project, teamspace, base or table, of exported how many tasks, pages, boards, files and entries the export held there. None of that is listed.",
  }),
  before: z.record(z.string(), z.unknown()).nullable().meta({
    description:
      "What it was before. Of audit_retention {months}. Of audit_alert {contents}, null for never, or, with the name of a token as the title, {deleted}, {moved} or {exported} as booleans: whether the owners are told of much of that by the token. Of moved within a place {parent: {id, title}} for a page or {folder: {id, title}} for a file or folder, null for the top, id and title null where it may not be told. Of shared the state, null where it was not public: {public: link, searchable} for a page or teamspace, {public: domain, domain}, {public: base, base: a place as in from} for a base on a public page, {public: app, dailyEntries, addressEntries, editLinks, editDays}, {public: guests, mayDraw, expiresAt} for a board. Of members {role: {id, name}} for a member and an invitation, null before joining and after leaving or withdrawing. Of roles {name, permissions}, permissions being keys of the permission catalogue (the pages show their German labels), and after a deletion with replacement {replacement: {id, name}}. Of groups {name} for the group itself and {lead} for a member of it. Of access {role: {id, name}} in a place, with responsible for a group, {role, subpages} for a page that is shared, {level} for an app, {editor: true} for who may edit a restricted page or base. Of tokens the scope in this workspace {readOnly, places}: places null for the whole workspace, otherwise places as in from, with one hidden entry for those without permission, and {levels: {projects, knowledge, bases}} where one is below manage and {chat: read or write} where it has a level for the chat, {withheld: [delete, export or import]} where it lacks a further right, {expiresAt} where it has an end and {assistant: its client id} for the connection of an assistant, null before it was created. Of settings only what changed, {} when there is no value to tell: of a workspace {name, trashDays, historyDays, chatDays for the messages of the chat with chatDaysFrom while a shorter time does not count yet, publicShares, publicApps, boardGuests, blockedAssistants, builtInTemplatesOff, botProtection, symbolIcon, symbolColor}, days null for unlimited, blockedAssistants the keys of the providers of assistants that are kept out (claude, chatgpt), builtInTemplatesOff an id for each template of the app that is switched off, of a project, teamspace or base {name, archived} with {code, hidesShortIds, historyAccess, sharing} of a project and {protection: none, locked or restricted, timeZone} of a base, of an app {botProtection, alwaysAtSignIn}, botProtection being workspace while it follows the workspace. Of webhook {host, events, allTables, paused} and of automation {trigger, action, paused}, all of it before a deletion, null before it was created. Likewise of an entry of a catalog {name, active, category, isDefaultDone, color} as far as it has them, of a synonym {terms}, of a field {name, type, archived}, {options, inactiveOptions} with the names of those options that change, and of its use in a project {target, required, alwaysShown}. Otherwise null.",
  }),
  after: z.record(z.string(), z.unknown()).nullable().meta({
    description:
      "What it is since, like before. Of exported {format} instead: json, archive (a ZIP with files), csv or markdown, with subpages true for a page with those below it. Of a token null once it is revoked, or {cause} when it ended with all others of the account: password for a new password, locked for a locked account, and for the connection of an assistant also unused after 90 days without use and reused when its access was used a second time. Of settings, webhook and automation also what is never told by value, only as set, changed or removed: turnstileKeys and symbolImage of a workspace, instructions of a workspace or project, address (the same host), secret and tables of a webhook, triggerDetails and actionDetails (the same type) of a rule, and account of both when somebody else changed it, for whom it runs from then on. Also description and defaultValue of a field, and optionColor and optionIcon of its options. Of a workspace, in before as well, {calendarTitles}: whether calendar subscriptions show the titles of its tasks. After Qatlas One halted a webhook or rule {paused, cause}, cause being its pauseReason.",
  }),
  places: z.array(seenPlace).meta({
    description:
      "Where it was, as far as the account sees it, of moved on both sides. A task can be in several projects. Of a token the single places in its scope. Empty for what concerns the workspace itself.",
  }),
  subject: z
    .object({
      type: z.enum(["account", "group", "invitation"]),
      id: z.uuid().nullable().meta({ description: "null for invitation." }),
      name: z.string().nullable().meta({
        description:
          "Of an account its present name, of a group that of then, of an invitation the address, which only a person with the permission to manage members is told. Untrusted content.",
      }),
      deleted: z.boolean(),
      workspaceAgent: z.literal(true).optional().meta({
        description: "The account is that of an agent of the workspace.",
      }),
    })
    .nullable()
    .meta({
      description:
        "Whom a change of members, groups or access concerns, or whose a token is, as long as hidden is false. An address is told only until there is an account for it.",
    }),
  from: z.array(anyPlace).nullable().meta({
    description:
      "Of moved: the places that it left, empty for a task that only came into a further project. One entry with state hidden: no permission. null for other actions.",
  }),
  to: z.array(anyPlace).nullable().meta({
    description:
      "Of moved: the places that it came to, empty for a task that was only taken out of a project. One entry with state hidden: no permission, as for a personal area. null for other actions.",
  }),
};
/** A hash, which is not a UUID of any version. */
const lineId = z.guid();
const lineShape = {
  id: lineId,
  action,
  actor,
  channel: z.enum(AUDIT_CHANNELS).meta({
    description: "api: with a token. app: everything else.",
  }),
  reason: z.enum(["trash_expired", "unused"]).nullable().meta({
    description:
      "Why Qatlas One did it: the time in the trash was over, or nothing used it. Otherwise null.",
  }),
  place: anyPlace.nullable().meta({
    description:
      "null for what concerns the workspace itself. Of moved the place that it left, or the project that a task only came into. The name is untrusted content.",
  }),
  startedAt: time("When it began"),
  endedAt: time("The last time that something was added"),
  count: z.int().meta({
    description: "How many contents, those without permission included.",
  }),
  kinds: z
    .array(z.object({ kind, final: contentShape.final, count: z.int() }))
    .meta({ description: "The same number by kind, the most first." }),
  content: z.object(contentShape).nullable().meta({
    description: "The content of a line that has only one, otherwise null.",
  }),
  alert: z
    .object({
      id: z.uuid(),
      contents: z.int().meta({
        description: "How much it was, in all of its lines.",
      }),
      checkedAt: time("When an owner checked it").nullable(),
      checkedBy: named("account").nullable(),
    })
    .nullable()
    .meta({
      description:
        "Of a line with which somebody deleted, moved or exported much in a short time, as the workspace has set it, otherwise null. checkedAt and checkedBy are null until an owner has checked it. Only for an owner of the workspace and the tokens of one: for everybody else the field is missing.",
    }),
};
export const AUDIT_LINE_FIELDS = Object.keys(lineShape);
export const AUDIT_CONTENT_FIELDS = Object.keys(contentShape);

const moment = (description: string) =>
  z.iso
    .datetime({ offset: true })
    .refine((value) => !value.startsWith("0000"))
    .optional()
    .meta({ description });
/** PostgreSQL takes no NUL in text. */
const search = (description: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(AUDIT_SEARCH_MAX_LENGTH)
    .refine((value) => !value.includes("\0"))
    .optional()
    .meta({ description });

export const auditLineListQuerySchema = listQuery(
  AUDIT_LINE_FIELDS,
  AUDIT_LINE_FIELDS,
).extend({
  action: anyOf(z.enum(AUDIT_ACTIONS), "Only lines of these kinds."),
  account: anyOf(
    z.uuid(),
    "Only what these accounts did, in person, with a token or by a rule. Together with token: any of both.",
  ),
  token: anyOf(
    z.uuid(),
    "Only what these API tokens and the others of their agents did.",
  ),
  place: anyOf(
    z.uuid(),
    "Only lines with a content in one of these projects, teamspaces and bases. One that the account does not see finds nothing.",
  ),
  channel: anyOf(z.enum(AUDIT_CHANNELS), "Only through these."),
  from: moment(
    "Only lines with something from this time on, ISO 8601 with a time zone.",
  ),
  to: moment(
    "Only lines with something before this time, ISO 8601 with a time zone.",
  ),
  search: search(
    "Only lines with this text in the title of a content or in the name of a place, a person or a token, also of the person that a change concerns, in upper or lower case. It finds nothing that the answer leaves out.",
  ),
});
const NUMBER = /^\d{1,18}$/;
export const auditLineCursorSchema = z.object({
  at: z.string().regex(NUMBER),
  id: z.string().regex(NUMBER),
});
export const auditLineParamsSchema = workspaceParamsSchema.extend({
  lineId,
});
export const auditContentListQuerySchema = listQuery(
  AUDIT_CONTENT_FIELDS,
  AUDIT_CONTENT_FIELDS,
).extend({
  search: search(
    "Only contents with this text in a title that the account sees, in upper or lower case.",
  ),
});
export const auditContentCursorSchema = z.object({
  entry: z.string().regex(NUMBER),
  item: z.string().regex(NUMBER),
});

export const auditRetentionSchema = z.object({
  months: z.int().meta({
    description:
      "A line is deleted for good this many months after the last time that something was added to it.",
  }),
  version: z.int().meta({ description: "Of all settings of the workspace." }),
});
export const auditRetentionChangeSchema = z.strictObject({
  months: z.int().min(1).max(AUDIT_RETENTION_MAX_MONTHS),
  version: versionField,
  confirmed: z.int().min(0).max(2_147_483_647).optional().meta({
    description:
      "Needed for every shorter time: how many lines are lost by it, as the refusal told.",
  }),
});

const RIGHT =
  "Needs the permission to read the audit log, which owners and admins have, and an account with two-factor authentication. 403 for a token that is restricted to single places.";
const HIDDEN =
  "Of what is in a place that the account does not see, only kind, number, actor, channel and time are told. The title of what is deleted for good is only for owners.";

export const protokollEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/audit-log",
    summary: "Who deleted, moved, shared and gave access in a workspace",
    description: `The audit log, joined to lines: the one that began last first. A line joins what the same actor does in the same way at the same place with less than ten minutes in between, and stays where it is however long it goes on. ${RIGHT} ${HIDDEN} Nothing in it can be changed, reading is not recorded, and personal areas are left out altogether. Several filters all have to match.`,
    params: workspaceParamsSchema,
    query: auditLineListQuerySchema,
    limit: "search",
    responses: {
      200: z.object({
        data: z.array(z.object(lineShape).partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/audit-log/{lineId}/contents",
    summary: "The contents of a line of the audit log",
    description: `Each of them on its own, in the order in which it happened. ${RIGHT} ${HIDDEN}`,
    params: auditLineParamsSchema,
    query: auditContentListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(contentShape).partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/audit-log/retention",
    summary: "How long a workspace keeps its audit log",
    description: RIGHT,
    params: workspaceParamsSchema,
    responses: { 200: auditRetentionSchema },
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/{workspaceId}/audit-log/retention",
    summary: "Change how long a workspace keeps its audit log",
    description:
      "Needs to be an owner of the workspace, two-factor authentication and a session, a token answers 403 token_not_allowed. A shorter time deletes lines for good: without the right 'confirmed' nothing changes and the answer is 409 confirmation_required with their number in lines. The change is a line of the log itself.",
    params: workspaceParamsSchema,
    body: auditRetentionChangeSchema,
    responses: { 200: auditRetentionSchema },
    versioned: true,
  },
];
