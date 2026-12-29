import { z } from "zod";
import {
  AGENT_EVENTS,
  AUDIT_EVENTS,
  CHAT_CHANNEL_EVENTS,
  DEADLINE_KINDS,
  DOMAIN_EVENTS,
  PUBLIC_APP_EVENTS,
  INSPECTION_EVENTS,
  MAX_PUSH_DEVICES,
  MAX_UNREAD_COUNT,
  NOTIFICATION_DAYS,
  NOTIFICATION_EVENTS,
  PUSH_DEVICE_NAME_MAX_LENGTH,
  REVIEW_KINDS,
  WATCH_STATES,
  WORKSPACE_EVENTS,
} from "@/lib/notifications/rules";
import { CHAT_CHANNEL_KINDS } from "@/lib/chat/rules";
import { WEBHOOK_URL_MAX_LENGTH } from "@/lib/webhooks/rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema, shortIdField, taskParamsSchema } from "./aufgaben";
import { baseEntryParamsSchema } from "./base-entries";
import { pageParamsSchema } from "./projektwissen";
import { projectParamsSchema } from "./zugriff";
import { peopleSearch } from "./people-search";

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});

const historyOnly =
  "null unless the account may see the history there, because only then it may know who acted when. For a mention in a comment, and for a task or an entry of a base whose last event is a comment, it is always told.";
const toldEvent = z.enum([
  ...NOTIFICATION_EVENTS,
  ...INSPECTION_EVENTS,
  ...WORKSPACE_EVENTS,
  ...DOMAIN_EVENTS,
  ...PUBLIC_APP_EVENTS,
  ...AUDIT_EVENTS,
  ...AGENT_EVENTS,
  ...CHAT_CHANNEL_EVENTS,
]);
const notificationShape = {
  id: z.uuid(),
  event: toldEvent.meta({
    description:
      "The last thing that happened. mention: a comment, the description of a task or a page mentions this account. assignment: the task was assigned to it. comment: somebody commented on the task or on the entry of a base. status: the status of the task changed. new_task: a task was added to the project. page_change: title, type or content of the page changed. deadline_near: a deadline is tomorrow or in an hour. deadline_overdue: a deadline has passed. automation: a rule of a project of the task, or of the base of the entry, tells this account. inspection and inspection_rule: somebody looks into a personal area, or the rules for that change. area_deletion: the personal area of a former member will be deleted. workspace_deleted and workspace_restored: an owner deleted the workspace, which another one may take back until its time is over, or took it back. These five only for a signed-in person, never for a token. domain_lost and domain_ended: the DNS record of the domain of a public teamspace is missing, and the domain is served no longer. Only for a signed-in person who manages the teamspace. app_limit: a public app will soon take no more entries today. Only for a signed-in person who manages its base. mass_action: somebody deleted, moved or exported much in a short time, as the audit log of the workspace shows. Only for a signed-in owner of the workspace, until an owner has checked it. token_expiry: an API token of the account ends soon, seven days before, one day before when it got its end at most seven days ahead. Of a token of an agent of the workspace those are told who manage it. Only for a signed-in person, never for a token. agent_unattended: whoever was responsible for an agent of the workspace has left it. Only for a signed-in owner of the workspace. page_review: a page is to be checked again, told on the day itself and, when that lay more than 14 days ahead, also a week before. For the person responsible for that, or while that one does not see the page for those who manage its place. chat_mention: a message of the chat mentions this account. Only for a signed-in person. chat_direct, chat_reply and chat_message, a message in a conversation with one person or agent, a reply in a thread the account takes part in and a message of a channel of which it wants to hear everything, only go to phones and never show here.",
  }),
  events: z.array(toldEvent).meta({
    description: "Everything that happened, each kind once.",
  }),
  count: z.int().meta({ description: "How often something happened." }),
  actor: actorSchema.nullable().meta({
    description: `Who did the last thing. ${historyOnly}`,
  }),
  workspaceId: z.uuid().nullable().meta({
    description:
      "The workspace it is about. null for token_expiry, which belongs to the account alone.",
  }),
  apiToken: z
    .object({
      id: z.uuid(),
      name: z.string(),
      expiresAt: z.string(),
      workspaceAgent: z
        .object({ name: z.string(), workspaceId: z.uuid() })
        .nullable()
        .meta({
          description:
            "The agent of a workspace that it belongs to, null for an own token.",
        }),
    })
    .nullable()
    .meta({
      description:
        "Only for token_expiry, null otherwise: the token and the end that was told, ISO 8601 in UTC.",
    }),
  review: z
    .object({
      kind: z.enum(REVIEW_KINDS),
      dueOn: z.string(),
      isOpen: z.boolean(),
      standsIn: z.boolean(),
    })
    .nullable()
    .meta({
      description:
        "Only for page_review, null otherwise, with the page in pageId. kind: soon a week before, due on the day itself or later when that was missed. dueOn: the day that was told, YYYY-MM-DD. isOpen: whether that day still counts, not once the page was checked or got another one. standsIn: whether it was told to those who manage the place, because the person responsible does not see the page.",
    }),
  projectId: z.uuid().nullable().meta({
    description:
      "The project it is about. For a task or page a project where the account sees it, null for a page elsewhere.",
  }),
  projectName: z
    .string()
    .nullable()
    .meta({ description: "The name of that project." }),
  teamspaceId: z.uuid().nullable().meta({
    description: "The teamspace the page lies in, null otherwise.",
  }),
  personalId: z.uuid().nullable().meta({
    description: "The personal area the page lies in, null otherwise.",
  }),
  taskId: z.uuid().nullable().meta({
    description:
      "The task it is about, null otherwise. Without a task, a page, an entry of a base and deadlines it is about the project.",
  }),
  taskTitle: z.string().nullable(),
  taskShortId: z.string().nullable().meta({
    description:
      "The short id of that task as the account sees it now, such as WEB-12.",
  }),
  pageId: z.uuid().nullable().meta({
    description: "The page it is about, null otherwise.",
  }),
  pageTitle: z.string().nullable(),
  baseEntryId: z.uuid().nullable().meta({
    description: "The entry of a base it is about, null otherwise.",
  }),
  baseEntryName: z.string().nullable().meta({
    description:
      "The value of the first field of that entry as text, null also when it is empty.",
  }),
  baseTableId: z
    .uuid()
    .nullable()
    .meta({ description: "The table of that entry." }),
  baseId: z.uuid().nullable().meta({ description: "The base of that entry." }),
  baseName: z.string().nullable(),
  commentId: z.uuid().nullable().meta({
    description:
      "The comment of the task or the entry with the mention, null for everything else. A mention of a task or an entry without it is in the description.",
  }),
  blockId: z.string().nullable().meta({
    description:
      "The block of the page with the mention, as in the page as JSON, null for everything else. It may be gone by now.",
  }),
  deadlines: z
    .array(
      z.object({
        taskId: z.uuid(),
        shortId: shortIdField,
        title: z.string(),
        kind: z.enum(DEADLINE_KINDS),
      }),
    )
    .nullable()
    .meta({
      description:
        "Only for deadline_near and deadline_overdue, null otherwise: the tasks the account still sees, at most 100. tomorrow: due the next day. hour: due within an hour. overdue: passed. count and events tell of these tasks alone. With a single one taskId names it, with several taskId and projectId are null.",
    }),
  chat: z
    .object({
      channelId: z.uuid(),
      kind: z.enum([...CHAT_CHANNEL_KINDS, "place", "direct", "agent"]),
      channelName: z.string().meta({
        description: "A conversation is called like the other person or agent.",
      }),
      threadId: z.uuid().nullable().meta({
        description:
          "The message whose thread it is about, null for the channel itself.",
      }),
      messageId: z.uuid(),
    })
    .nullable()
    .meta({
      description:
        "Only for chat_mention, null otherwise: the last message it counts. All unread mentions in one channel or thread are one notification, which is read once the account has read there up to that message.",
    }),
  createdOn: z.string().meta({
    description: "Calendar date in UTC of the last thing that happened.",
  }),
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `Its time, ISO 8601 in UTC. ${historyOnly}` }),
  readAt: z.string().nullable().meta({
    description: "ISO 8601 in UTC, null while it is unread.",
  }),
};
export const NOTIFICATION_CORE_FIELDS = [
  "id",
  "event",
  "events",
  "count",
  "actor",
  "projectId",
  "projectName",
  "taskId",
  "taskTitle",
  "taskShortId",
  "pageId",
  "pageTitle",
  "baseEntryId",
  "baseEntryName",
  "baseTableId",
  "baseId",
  "baseName",
  "commentId",
  "blockId",
  "createdOn",
  "createdAt",
  "readAt",
] as const;
export const notificationListQuerySchema = listQuery(
  Object.keys(notificationShape),
  NOTIFICATION_CORE_FIELDS,
).extend({
  unread: z.enum(["true", "false"]).default("false").meta({
    description: "true for unread notifications only. Default false.",
  }),
});
export const notificationCursorSchema = z.object({
  at: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
export const notificationParamsSchema = z.object({
  notificationId: z.uuid(),
});
export const notificationsReadSchema = z.strictObject({
  upTo: z.uuid().optional().meta({
    description:
      "Id of the newest notification that was seen. What arrived after it stays unread. Without it all are marked.",
  }),
});

const switches = {
  inApp: z.boolean().meta({
    description:
      "Whether it shows in the app: in the list and in the number of unread ones. Of chat_direct and chat_reply, which are never in the list: whether they count in the number at the chat.",
  }),
  onPhone: z.boolean().meta({
    description:
      "Whether it is sent to the devices on which the account turned notifications on. While there is none, and when sending fails for good, it shows in the app instead, except for chat_direct and chat_reply.",
  }),
};
const notificationSettingSchema = z.object({
  event: z.enum(NOTIFICATION_EVENTS),
  ...switches,
});
export const notificationSettingParamsSchema = z.object({
  event: z.enum(NOTIFICATION_EVENTS),
});
export const notificationSettingChangeSchema = z
  .strictObject(switches)
  .partial()
  .refine(
    ({ inApp, onPhone }) => inApp !== undefined || onPhone !== undefined,
    { message: "Send 'inApp', 'onPhone' or both." },
  );

const quietTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const quietHoursSchema = z.strictObject({
  enabled: z.boolean(),
  days: z.array(z.int().min(1).max(7)).min(1).max(7).meta({
    description: "On which days they begin, 1 for Monday to 7 for Sunday.",
  }),
  from: quietTime.meta({
    description: "HH:MM in the time zone of the account.",
  }),
  until: quietTime.meta({
    description:
      "The same. When it is not later than from, they end on the next day, so the same time means a whole day.",
  }),
});

const publicKey = z.string().max(100);
const ownQuietHoursSchema = quietHoursSchema.extend({
  timeZone: z.string().meta({
    description: "That of the account, which it sets in the app.",
  }),
});
const deviceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
});
export const pushDeviceParamsSchema = z.object({ deviceId: z.uuid() });
const subscriptionKey = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/)
  .meta({ description: "base64url without padding." });
export const pushSubscriptionSchema = z.strictObject({
  endpoint: z.string().max(WEBHOOK_URL_MAX_LENGTH).meta({
    description: "The address at the push service of the browser, https only.",
  }),
  keys: z.strictObject({ p256dh: subscriptionKey, auth: subscriptionKey }),
  publicKey: publicKey.meta({
    description: "The pushPublicKey that the subscription was made with.",
  }),
  name: z
    .string()
    .trim()
    .min(1)
    .max(PUSH_DEVICE_NAME_MAX_LENGTH)
    .optional()
    .meta({
      description:
        "What the list of devices calls it. Without it a name from the User-Agent.",
    }),
});

export const watchSchema = z.strictObject({
  state: z.enum(WATCH_STATES).meta({
    description:
      "watching: tell about it. muted: tell about nothing but mentions and assignments. none: tell only the person responsible.",
  }),
});

const personShape = { id: z.uuid(), name: z.string() };
const PERSON_FIELDS = ["id", "name"] as const;
export const MENTIONABLE_CORE_FIELDS = PERSON_FIELDS;
export const mentionableListQuerySchema = listQuery(
  PERSON_FIELDS,
  PERSON_FIELDS,
).extend({
  name: peopleSearch(" or in the name of a group"),
});
export const mentionableListSchema = z.object({
  data: z.array(z.object(personShape).partial()),
  nextCursor,
});
export const mentionableCursorSchema = z.object({
  name: z.string(),
  id: z.uuid(),
});

const NOTIFICATIONS = "/api/v1/notifications";
const VISIBLE =
  "Only those of this account, and only while the account and the token see the task, page, project or entry of a base: without access, and while it is in the trash, they do not exist.";

const ENTRY = "/api/v1/bases/{baseId}/tables/{tableId}/entries/{entryId}";
const WATCHED = [
  {
    kind: "task",
    params: taskParamsSchema,
    told: "Comments and changes of the status. Whoever is responsible for the task is told without watching it.",
  },
  {
    kind: "page",
    params: pageParamsSchema,
    told: "Changes of title, labels and content.",
  },
  {
    kind: "project",
    params: projectParamsSchema,
    told: "New tasks. Muting a project also mutes its pages, and those of its tasks that the account sees in no other project that is not muted, even if it watches them.",
  },
  {
    kind: "entry",
    path: ENTRY,
    params: baseEntryParamsSchema,
    told: "Comments. Whoever commented on the entry in person is told of later ones without watching it.",
  },
] as const;
const watchEndpoints = WATCHED.flatMap((watched): Endpoint[] => {
  const { kind, params, told } = watched;
  const path =
    "path" in watched
      ? `${watched.path}/watch`
      : `/api/v1/${kind}s/{${kind}Id}/watch`;
  return [
    {
      method: "GET",
      path,
      summary: `Whether the account watches the ${kind}`,
      description:
        "Personal: nobody else learns of it. none unless it was set.",
      params,
      responses: { 200: watchSchema },
    },
    {
      method: "PUT",
      path,
      summary: `Watch or mute the ${kind}`,
      description: `For the account, whether it acts itself or through an agent. Needs nothing but to see the ${kind}. ${told} Muted, the account still hears of mentions and assignments.`,
      params,
      body: watchSchema,
      responses: { 200: watchSchema },
    },
  ];
});

export const zusammenarbeitEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: NOTIFICATIONS,
    summary: "The notifications of the account",
    description: `The newest first, without the right to see the history by day. ${VISIBLE} Each mention has its own; that of a comment goes with it, and several in one page or description by the same author are one. Deadlines are told to whoever is responsible for a task or watches it, at 8 o'clock of the account on the day before and after, and an hour before one with a time. The end of an API token is told once to its account in person, never to a token. Those of one morning share one notification per workspace. Everything else about one task, page, project or entry of a base is one notification as long as that is unread, and somebody who changes many tasks at once is told of with their project. Nobody is told what they did in person, but what their agents did. They are deleted ${NOTIFICATION_DAYS} days after the last thing they tell of.`,
    query: notificationListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(notificationShape).partial()),
        nextCursor,
        unread: z.int().meta({
          description: `How many are unread altogether, at most ${MAX_UNREAD_COUNT}.`,
        }),
      }),
    },
  },
  {
    method: "PUT",
    path: `${NOTIFICATIONS}/{notificationId}/read`,
    summary: "Mark a notification as read",
    description:
      "For the account, whether it reads itself or through an agent. A notification that is read already stays as it is.",
    params: notificationParamsSchema,
    responses: { 204: null },
  },
  {
    method: "POST",
    path: `${NOTIFICATIONS}/read`,
    summary: "Mark all notifications as read",
    description: VISIBLE,
    body: notificationsReadSchema,
    responses: {
      200: z.object({
        marked: z.int().meta({ description: "How many were unread." }),
      }),
    },
  },
  {
    method: "GET",
    path: `${NOTIFICATIONS}/settings`,
    summary: "What the account is told about, and where",
    description:
      "One entry for every event a notification can tell of. Personal: nobody else learns of it.",
    responses: {
      200: z.object({
        events: z.array(notificationSettingSchema),
        pushPublicKey: publicKey.nullable().meta({
          description:
            "The key for PushManager.subscribe() in a browser. Null when this instance sends nothing to phones: everything chosen for the phone then shows in the app.",
        }),
      }),
    },
  },
  {
    method: "PATCH",
    path: `${NOTIFICATIONS}/settings/{event}`,
    summary: "Choose where the account is told about an event",
    description:
      "For the account, whether it chooses itself or through an agent. Counts from the next event on. With both off the account is not told of it.",
    params: notificationSettingParamsSchema,
    body: notificationSettingChangeSchema,
    responses: { 200: notificationSettingSchema },
  },
  {
    method: "GET",
    path: `${NOTIFICATIONS}/quiet-hours`,
    summary: "When the phones of the account stay silent",
    description:
      "Personal: nobody else learns of it. Off until the account turns them on. They hold back everything that goes to a phone. In the app nothing changes, and what is still unread when they end goes out then, once.",
    responses: { 200: ownQuietHoursSchema },
  },
  {
    method: "PUT",
    path: `${NOTIFICATIONS}/quiet-hours`,
    summary: "Set when the phones of the account stay silent",
    description:
      "For the account, whether it sets them itself or through an agent. What waits already still waits for the end it was given.",
    body: quietHoursSchema,
    responses: { 200: ownQuietHoursSchema },
  },
  {
    method: "GET",
    path: `${NOTIFICATIONS}/badge`,
    summary: "The number for the symbol of the app",
    description:
      "In all workspaces of the account: the unread notifications in the list and everything unread that counts at the chat. A mention in the chat counts once. A phone gets the same number with every message. Only in person, not with a token.",
    responses: { 200: z.object({ count: z.int() }) },
  },
  {
    method: "GET",
    path: `${NOTIFICATIONS}/devices`,
    summary: "The devices that get notifications of the account",
    description: `Only in person, not with a token. The oldest first, at most ${MAX_PUSH_DEVICES}. A device belongs to the session in which it was signed up and goes with that.`,
    responses: { 200: z.object({ data: z.array(deviceSchema) }) },
  },
  {
    method: "POST",
    path: `${NOTIFICATIONS}/devices`,
    summary: "Send notifications of the account to this browser",
    description: `Only in person, not with a token, for the session of the request. A browser belongs to the account that signed it up last. At most ${MAX_PUSH_DEVICES} devices, one more is refused with 409, like a subscription made with another key.`,
    body: pushSubscriptionSchema,
    responses: { 201: deviceSchema },
    errors: [409],
  },
  {
    method: "DELETE",
    path: `${NOTIFICATIONS}/devices/{deviceId}`,
    summary: "Send no more notifications to a device",
    description: "Only in person, not with a token.",
    params: pushDeviceParamsSchema,
    responses: { 204: null },
  },
  ...watchEndpoints,
  {
    method: "GET",
    path: "/api/v1/tasks/{taskId}/mentionable",
    summary:
      "The people who can be mentioned in the description and comments of a task",
    description:
      "By name. Everybody with access to a project of the task that this account sees, also through a group or as an owner of the workspace.",
    params: taskParamsSchema,
    query: mentionableListQuerySchema,
    responses: { 200: mentionableListSchema },
  },
  {
    method: "GET",
    path: "/api/v1/pages/{pageId}/mentionable",
    summary: "The people who can be mentioned on a page",
    description:
      "By name. Everybody with access to the project or teamspace of the page, also through a group or as an owner of the workspace.",
    params: pageParamsSchema,
    query: mentionableListQuerySchema,
    responses: { 200: mentionableListSchema },
  },
  {
    method: "GET",
    path: `${ENTRY}/mentionable`,
    summary:
      "The people who can be mentioned in the description and the comments of an entry",
    description:
      "By name. Everybody with access to the base, also through a group or as an owner of the workspace.",
    params: baseEntryParamsSchema,
    query: mentionableListQuerySchema,
    responses: { 200: mentionableListSchema },
  },
];
