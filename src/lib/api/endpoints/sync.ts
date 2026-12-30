import { z } from "zod";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { workspaceParamsSchema } from "./zugriff";

export const CHANGE_FIELDS = [
  "type",
  "id",
  "projectId",
  "teamspaceId",
  "baseId",
  "personalId",
  "kind",
  "version",
] as const;

export const changeSchema = z.object({
  type: z.string().meta({
    description:
      "Type of the object: workspace, workspace_member, project, project_member, project_group, teamspace, teamspace_member, teamspace_group, base, base_member, base_group, base_table, base_field, base_field_option, base_entry, base_comment, base_entry_files, base_page_view, base_page_form, base_app, base_app_draft, personal, personal_member, group, role, symbol, instructions, chat_retention, chat_channel, chat_channel_member and others. symbol is what was chosen for the object of the same id, instructions are what agents are told for work in the workspace or project of the same id, chat_retention is how long the workspace of the same id keeps the messages of its chat, base_entry_files are the attachments of the entry of the same id, base_page_view is a view of a table made for a place on some page, base_page_form a form made for one. base_app is an app as everybody who sees the base gets it, base_app_draft the same app where only those who may manage the base notice the change, such as of its draft or before it is published. group and role belong to the workspace, project_group, teamspace_group and base_group (the role of a group in a place) to that place. chat_channel_member tells that somebody came into or left the channel of the chat with this id, or manages it from now on or no longer, for the channel of a project or teamspace that something changed about the roles there, for a conversation with one person or agent that who can write in it or whether the agent is reachable may have changed. Only who may read a channel gets its entries, and a token none.",
  }),
  id: z.uuid().meta({
    description:
      "Id of the object; for a membership the id of the account, for project_group, teamspace_group and base_group the id of the group, for chat_channel_member that of the channel.",
  }),
  projectId: z.uuid().nullable().meta({
    description: "The project the object belongs to, null outside a project.",
  }),
  teamspaceId: z.uuid().optional().meta({
    description:
      "The teamspace the object belongs to. Only on entries of a teamspace.",
  }),
  baseId: z.uuid().optional().meta({
    description: "The base the object belongs to. Only on entries of a base.",
  }),
  personalId: z.uuid().optional().meta({
    description:
      "The personal area the object belongs to. Only on entries of one.",
  }),
  kind: z.enum(["upsert", "delete", "access_lost", "access_gained"]).meta({
    description:
      "upsert: created or changed, read it again. delete: gone, also when it is only in the trash. With a base_table everything in it is gone, and when that comes back as upsert, read its fields, entries and views again as well. The same goes for the comments and attachments of a base_entry. With a base_app or base_app_draft the whole app is gone, its draft and versions included. access_lost: the calling account lost the project, teamspace, base, personal area, chat channel or workspace, also because it was deleted, drop everything of it, and the tasks that a project in a personal area showed only because of it. access_gained: it got access, load it. Both only for the first way into a place and the last one, an account with another way, own or through a group, gets neither. A token gets both as well when the account changes what the token itself reaches.",
  }),
  version: z.int().nullable().meta({
    description:
      "Version after the change, null for objects without versions, for a base_app, and for a base_table whose entries were only calculated again: read them again, their versions are the same. Skip the entry when you hold this version or a newer one.",
  }),
});

/** Binds a position to its workspace, a cursor of another one is refused. */
export const changeCursorSchema = z.object({
  workspaceId: z.uuid(),
  seq: z.int().min(0),
});

const { cursor, ...listParams } = listQuery(CHANGE_FIELDS, CHANGE_FIELDS).shape;

export const changeListQuerySchema = z.strictObject({
  after: cursor.meta({
    description:
      "Opaque value of nextCursor from the previous call. Without it the answer has no entries, only the current cursor.",
  }),
  ...listParams,
});

export const changeStreamQuerySchema = z.strictObject({
  after: cursor.meta({
    description:
      "Where to continue: nextCursor of the changes call or the id of the last event. Without it the stream starts now. The header Last-Event-ID goes first, browsers send it when they reconnect.",
  }),
});

export const changeListSchema = z.object({
  data: z.array(changeSchema.partial()),
  nextCursor: z.string().meta({
    description:
      "The 'after' of the next call, also when there is nothing new.",
  }),
  hasMore: z.boolean().meta({
    description: "Whether more entries are waiting already.",
  }),
});

export const syncEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/changes",
    summary: "The changes in a workspace since a cursor",
    description:
      "Gapless and in order, only what the account may see, plus the loss of its own access. To start, call it without 'after' to get a cursor, then load the data, then follow with 'after'. Entries are hints without content: read the named object for its state. Entries are kept for 30 days; an older cursor answers 410 cursor_expired, then start again. After losing the workspace the account still gets its access_lost entries with its last cursor, everything else answers 404.",
    params: workspaceParamsSchema,
    query: changeListQuerySchema,
    responses: { 200: changeListSchema },
    errors: [410],
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/changes/stream",
    summary: "The changes in a workspace as they happen",
    description: [
      "Server-Sent Events with the same entries as the changes call, in order and without a gap. The id of an event is a cursor, continue with it as 'after' or Last-Event-ID; an event without an id leaves it as it was. Only opening counts against the limit.",
      "Events: 'change' carries one entry as data. 'cursor' has no data, its id is the current cursor; it comes at the start and whenever nothing was sent for 20 seconds, so a silence much longer than that means the connection is dead. 'expired' means that entries after the given cursor are gone: reload all data, the stream goes on from the id of this event. 'end' is the last event, do not reconnect: its data is {reason}, with access_lost when the account or its token lost the workspace and unauthenticated when it signed out, the session or the token expired or the token was revoked. The reason too_many_streams comes at once instead of anything else when the token, or the account over its sessions, holds as many streams open as the instance allows: close one or try again later, with growing pauses.",
      "'chat' tells of the messages of the chat, own ones included, and has no id. Its data is {channelId, changesCursor, message}: message is one that was written, changed or deleted, or whose replies or reactions became more or fewer, or that a task was made from, or one of whose files the virus scan has released or blocked, as it is now and in the form the messages of a channel have. It is null in an open channel that the account is not in, and wherever messages are gone because the workspace no longer keeps them: something happened there, call the changes of its messages, and of the replies, if you show it, and read what is unread again. changesCursor is the 'after' of those changes for everything beyond this event. A session gets this for every channel it may read, a token never.",
      "'chat_read' tells that the account has read in a channel it is in, has hidden it or no longer, or has chosen what of it it is told, on whatever device. Its data is {channelId, readPosition, lastPosition, unread, hidden, notify, counts} as the channel has them at that moment, and it has no id. Only the account itself gets it, a token never. After every connect read the channels again for what was before.",
      "'chat_reply' tells of a reply in a thread in the same way: it was written, changed or deleted, got or lost a reaction, a task was made from it, or the virus scan has released or blocked one of its files. Its data is {channelId, threadId, changesCursor, message}, threadId is the message it replies to and changesCursor the 'after' of the changes of the replies to that one. The message itself follows as 'chat' when a reply was written or deleted. An account that is not in the channel gets only the 'chat' without a message, then call the changes of the replies of a thread you show.",
      "'chat_thread' tells how far the account has read in a thread it takes part in. Its data is {channelId, threadId, readPosition, lastPosition, unread, counts} as the thread has them at that moment. It comes after something happened to a reply there and after the account has read there, on whatever device. Neither has an id, and a token gets none of them. After every connect read the threads again for what was before.",
      "'chat_agent' tells that an agent runs that the account can see in the chat: one it can write to, or one that has written, is mentioned or is in a channel it reads. Its data is {agentId, runningUntil}, and it has no id. It comes at most once a minute for each agent and tells nothing of an agent that stops: once runningUntil is over, it does not run any more. For how things are at the beginning see runningUntil at the agents themselves. A token gets none.",
      "Messages come from the moment on in which the first event of a connection arrives, whatever cursor the stream was opened with. So nothing is lost in this order: open the stream, wait for its first event, then catch up in every channel you hold, with the changes of its messages after your own cursor or by reading the messages, and only after that keep the changesCursor of the events. Do the same after every reconnect. Threads you show are caught up in the same way, with the changes of their replies. Of two copies of a message the one with the higher revision counts. A channel the account comes into later follows by itself: when a change names a chat_channel or chat_channel_member you do not know, read its messages after that.",
      "Rights are checked whenever something is sent. Losing a project arrives as a change of kind access_lost, after it nothing of that project follows. A stream that closes without 'end' may be opened again.",
    ].join(" "),
    params: workspaceParamsSchema,
    query: changeStreamQuerySchema,
    responses: { 200: "events" },
  },
];
