import { z } from "zod";
import {
  MAX_UNREAD_COUNT,
  NOTIFICATION_DAYS,
  PERSON_NAME_MAX_LENGTH,
} from "@/lib/notifications/rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema, taskParamsSchema } from "./aufgaben";

const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});

const notificationShape = {
  id: z.uuid(),
  event: z.enum(["mention"]).meta({
    description: "mention: the comment mentions this account.",
  }),
  actor: actorSchema,
  workspaceId: z.uuid(),
  projectId: z.uuid().meta({
    description: "A project of the task that the account sees.",
  }),
  taskId: z.uuid(),
  taskTitle: z.string(),
  commentId: z.uuid(),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  readAt: z.string().nullable().meta({
    description: "ISO 8601 in UTC, null while it is unread.",
  }),
};
export const NOTIFICATION_CORE_FIELDS = [
  "id",
  "event",
  "actor",
  "taskId",
  "taskTitle",
  "commentId",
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

const personShape = { id: z.uuid(), name: z.string() };
const PERSON_FIELDS = ["id", "name"] as const;
export const MENTIONABLE_CORE_FIELDS = PERSON_FIELDS;
export const mentionableListQuerySchema = listQuery(
  PERSON_FIELDS,
  PERSON_FIELDS,
).extend({
  name: z.string().max(PERSON_NAME_MAX_LENGTH).optional().meta({
    description:
      "Only people whose name contains this text, in upper or lower case.",
  }),
});
export const mentionableCursorSchema = z.object({
  name: z.string(),
  id: z.uuid(),
});

const NOTIFICATIONS = "/api/v1/notifications";
const VISIBLE =
  "Only those of this account, and only while the account and the token see the task: without access, and while the task is in the trash, they do not exist.";

export const zusammenarbeitEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: NOTIFICATIONS,
    summary: "The notifications of the account",
    description: `The newest first. ${VISIBLE} They are deleted ${NOTIFICATION_DAYS} days after they arose, and with the comment they tell of.`,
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
    path: "/api/v1/tasks/{taskId}/mentionable",
    summary: "The people who can be mentioned in comments of a task",
    description:
      "By name. Everybody with access to a project of the task that this account sees, also through a group or as an owner of the workspace.",
    params: taskParamsSchema,
    query: mentionableListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(personShape).partial()),
        nextCursor,
      }),
    },
  },
];
