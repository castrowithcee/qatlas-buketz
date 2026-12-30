import { z } from "zod";
import {
  CHAT_CHANNEL_ARCHIVE_FILTERS,
  CHAT_CHANNEL_DESCRIPTION_MAX_LENGTH,
  CHAT_CHANNEL_KINDS,
  CHAT_CHANNEL_NAME_MAX_LENGTH,
  CHAT_FILES_MAX,
  CHAT_LINK_KINDS,
  CHAT_LINK_TARGETS_MAX,
  CHAT_LINKS_MAX,
  CHAT_NOTIFY_LEVELS,
  CHAT_REACTION_PEOPLE_SHOWN,
  CHAT_REACTIONS_MAX,
  CHAT_RETENTION_MAX_DAYS,
  CHAT_RETENTION_MIN_DAYS,
  CHAT_THREAD_PEOPLE_SHOWN,
} from "@/lib/chat/rules";
import {
  AGENT_MENTION_PREFIX,
  MAX_MENTIONS,
  MENTION_PREFIX,
} from "@/lib/notifications/rules";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema, scanStatusSchema, taskParamsSchema } from "./aufgaben";
import { FILE_UPLOAD_BODY, fileCreationQuerySchema } from "./dateien";
import {
  nextCursor,
  pageParamsSchema,
  teamspaceParamsSchema,
} from "./projektwissen";
import { peopleSearch } from "./people-search";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";
import {
  mentionableListQuerySchema,
  mentionableListSchema,
} from "./zusammenarbeit";

const CHANNELS = "/api/v1/workspaces/{workspaceId}/chat-channels";
const CHANNEL = `${CHANNELS}/{channelId}`;
const MENTIONABLE = `${CHANNEL}/mentionable`;
const MENTIONABLE_AGENTS = `${CHANNEL}/mentionable-agents`;

const kind = z.enum(CHAT_CHANNEL_KINDS).meta({
  description:
    "open: everybody in the workspace but its guests reads it and may join. private: it exists only for those in it, not for an owner either.",
});

const notify = z.enum(CHAT_NOTIFY_LEVELS).meta({
  description:
    "all: also every message of the channel, only on the phone. mentions: only mentions, and replies in threads the account takes part in. muted: nothing at all, not even a mention. In a direct conversation, where every message and reply counts as a direct message, only all and muted.",
});

const chatPersonSchema = z.object({
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z
    .string()
    .meta({ description: "A deleted account is called 'Gelöschtes Konto'." }),
});
const chatParticipantSchema = chatPersonSchema.extend({
  agent: z
    .object({
      id: z.uuid(),
      tokenName: z.string().meta({ description: "Its present name." }),
    })
    .optional()
    .meta({
      description:
        "Only when it was an agent and not the person: id and name are then those of its account. A person and its agent come apart.",
    }),
});
const runningUntil = z.string().nullable().meta({
  description:
    "Until when the agent counts as running, ISO 8601 in UTC, two minutes after a call with one of its tokens and so for as long as it waits for messages. null when it does not run. Calls again move it on, noted at most once a minute: 'chat_agent' in the stream of the changes tells of that, and nothing tells when the time is over.",
});
const chatAgentSchema = z
  .object({
    id: z.uuid(),
    deleted: z.boolean(),
    runningUntil,
    responsible: chatPersonSchema.nullable().meta({
      description:
        "The person it belongs to, or who looks after an agent of the workspace, null without one.",
    }),
  })
  .optional();
const chatAgentChoiceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  workspaceAgent: z.boolean().meta({
    description:
      "It belongs to the workspace and not to the account. Whoever knows one of its tokens can read what is written to it.",
  }),
  runningUntil,
});
const writableChatAgentSchema = chatAgentChoiceSchema.extend({
  reachable: z.boolean().meta({
    description:
      "Whether it has a valid token that reads the chat of the workspace at this moment. Without one it can be written to all the same, and reads that once it has one. That a token expires no change tells.",
  }),
});

export const chatChannelSchema = z.object({
  id: z.uuid(),
  name: z.string().meta({
    description:
      "Several channels may share one. A conversation has none of its own, it is called like the other person or agent.",
  }),
  kind: z.enum([...CHAT_CHANNEL_KINDS, "place", "direct", "agent"]).meta({
    description:
      "open: everybody in the workspace but its guests reads it and may join. private: it exists only for those in it, not for an owner either. place: the channel of a project or teamspace, for whoever sees that place. direct: a conversation between two people, which exists for nobody else. agent: one between a person and an agent, which exists for that person in a session and for that agent.",
  }),
  general: z.boolean().meta({
    description:
      "The one channel that everybody in the workspace but its guests is in. It can be renamed and described, but neither left, archived nor deleted.",
  }),
  description: z.string().meta({ description: "Plain text, may be empty." }),
  archived: z.boolean().meta({
    description:
      "It stays readable, but nobody writes, joins or is invited. Of the channel of a place: whether the place is archived.",
  }),
  place: z
    .object({
      id: z.uuid(),
      kind: z.enum(["project", "teamspace"]),
      name: z.string(),
    })
    .nullable()
    .meta({ description: "Whose channel it is. null for every other kind." }),
  person: chatPersonSchema
    .extend({
      deleted: z.boolean().meta({ description: "The account is deleted." }),
    })
    .nullable()
    .meta({
      description:
        "With whom the direct conversation is, and for an agent the person of its conversation. null for every other kind.",
    }),
  agent: writableChatAgentSchema
    .extend({ deleted: z.boolean() })
    .nullable()
    .meta({
      description:
        "The agent that the conversation is with. null for every other kind, and for a token.",
    }),
  guests: z.boolean().nullable().meta({
    description:
      "Whether guests of the workspace read along, because they see the place. null for every other kind.",
  }),
  joined: z.boolean().meta({
    description:
      "Whether the account is in it. In the channel of a place is everybody who sees the place, in a conversation each of the two.",
  }),
  canWrite: z.boolean().meta({
    description:
      "Whether the account may write in it now: it is in it, in the channel of a place it may also comment in the place, in a conversation it can write to the other person or agent, and nothing is archived.",
  }),
  canManage: z.boolean().meta({
    description:
      "Never for a token. Whether the account manages it: whoever created it or was made a manager, open ones also whoever may manage the settings of the workspace, that of a place whoever manages the place, a conversation nobody.",
  }),
  hidden: z.boolean().meta({
    description:
      "The account has taken it out of its own list. What is unread there is still counted here, but belongs in no total. Only for the channel of a place, and for a conversation until the next message in it.",
  }),
  memberCount: z.int().nullable().meta({
    description:
      "null for the channel of a place, which has no members, and for a conversation.",
  }),
  lastPosition: z.int().meta({
    description:
      "Position of the last message, also when it is gone. 0 when there never was one.",
  }),
  readPosition: z.int().nullable().meta({
    description:
      "Up to which position the account has read the messages, 0 for none. null when it is not in the channel, and for a token.",
  }),
  unread: z.int().nullable().meta({
    description:
      "How many messages of others came after that, deleted ones left out. Those of its own agents count as well. null like readPosition.",
  }),
  notify: notify.nullable().meta({
    description:
      "What of it the account is told, mentions unless it chose otherwise, in a conversation with one person or agent all. null like readPosition.",
  }),
  counts: z.boolean().meta({
    description:
      "Whether what is unread here belongs in the number at the chat, unless it is hidden or archived: not when the channel is muted, and in a conversation with one person or agent not when the account wants to see no direct messages in the app. Never for a token.",
  }),
  version: z.int().meta({
    description:
      "Needed to change or delete the channel. Who is in it does not count for it.",
  }),
});
export const CHAT_CHANNEL_CORE_FIELDS = ["id", "name", "kind", "joined"];
export const chatChannelListQuerySchema = listQuery(
  Object.keys(chatChannelSchema.shape),
  CHAT_CHANNEL_CORE_FIELDS,
).extend({
  joined: z.enum(["true", "false"]).optional().meta({
    description:
      "true: only channels the account is in. false: only open ones it could join.",
  }),
  archive: z.enum(CHAT_CHANNEL_ARCHIVE_FILTERS).default("all").meta({
    description:
      "Only channels that are not archived (active), only archived ones, or all. Default all.",
  }),
  hidden: z.enum(["true", "false"]).default("false").meta({
    description:
      "true: only the channels of places that the account has hidden. Default false.",
  }),
});
export const chatConversationSchema = chatChannelSchema.extend({
  lastMessageAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC: when the last message that is still there was written, also a deleted one. null while there is none.",
  }),
});
export const CHAT_CONVERSATION_CORE_FIELDS = [
  "id",
  "person",
  "agent",
  "unread",
  "lastMessageAt",
];
export const chatConversationListQuerySchema = listQuery(
  Object.keys(chatConversationSchema.shape),
  CHAT_CONVERSATION_CORE_FIELDS,
);
export const chatConversationParamsSchema = workspaceParamsSchema.extend({
  accountId: z.uuid(),
});

export const chatAgentQuerySchema = z.strictObject({
  q: peopleSearch("").meta({
    description:
      "Only agents who have every word of this somewhere in their name, compared as for people.",
  }),
});
export const chatAgentParamsSchema = workspaceParamsSchema.extend({
  agentId: z.uuid(),
});

/** The cursor of the channels and of their members. */
export const chatCursorSchema = z.object({ name: z.string(), id: z.uuid() });

const name = z.string().meta({
  description: `1 to ${CHAT_CHANNEL_NAME_MAX_LENGTH} characters after trimming, in one line.`,
});
const description = z.string().meta({
  description: `Up to ${CHAT_CHANNEL_DESCRIPTION_MAX_LENGTH} characters of plain text.`,
});
export const chatChannelCreationSchema = z.strictObject({
  name,
  kind: kind.meta({
    description:
      "open for everybody in the workspace but its guests, private for those invited only. It can never be changed.",
  }),
  description: description.default(""),
});
export const chatChannelChangeSchema = z
  .strictObject({
    version: versionField,
    name: name.optional(),
    description: description.optional(),
    archived: z.boolean().optional().meta({
      description: "true archives the channel, false brings it back.",
    }),
  })
  .refine(
    ({ name, description, archived }) =>
      name !== undefined || description !== undefined || archived !== undefined,
    "Name at least one of name, description and archived.",
  );
export const chatChannelParamsSchema = workspaceParamsSchema.extend({
  channelId: z.uuid(),
});
export const chatChannelRestorationSchema = z.strictObject({
  version: versionField,
});

export const chatHiddenSchema = z.strictObject({ hidden: z.boolean() });
export const chatNotifySchema = z.strictObject({ notify });
export const placeChatSchema = z.object({
  channel: chatChannelSchema.nullable().meta({
    description: "null while the place has none that is switched on.",
  }),
  switchedOff: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description:
      "The channel that switching on brings back with its messages. Only for whoever manages the place, otherwise null.",
  }),
  canSwitch: z.boolean().meta({
    description:
      "Whether the account may switch it on and off. Never in a personal area.",
  }),
});
export const placeChatChangeSchema = z.strictObject({ enabled: z.boolean() });

export const chatMemberSchema = z.object({
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z.string(),
  external: z.boolean().meta({ description: "Guest of the workspace." }),
  manages: z.boolean().meta({
    description:
      "Made a manager of the channel. Who manages an open one through the settings of the workspace is not marked.",
  }),
  agent: chatAgentSchema.meta({
    description: "Only of an agent of the workspace, which never manages.",
  }),
});
export const CHAT_MEMBER_FIELDS = Object.keys(chatMemberSchema.shape);
export const chatMemberListQuerySchema = listQuery(
  CHAT_MEMBER_FIELDS,
  CHAT_MEMBER_FIELDS,
).extend({
  q: peopleSearch(" or in the name of a group"),
});
export const chatMemberCreationSchema = z.strictObject({
  accountId: z.uuid().meta({
    description:
      "A member of the workspace, or the account of one of its agents.",
  }),
});
export const chatCandidateQuerySchema = z.strictObject({
  search: z.string().trim().min(1).max(200).meta({
    description: "A part of the name, without regard to case.",
  }),
});
export const chatCandidateSchema = z.object({
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z.string(),
  external: z.boolean().meta({ description: "Guest of the workspace." }),
  agent: z.literal(true).optional().meta({
    description: "Only of an agent of the workspace.",
  }),
});
export const CHAT_CANDIDATES_MAX = 20;
export const chatMemberChangeSchema = z.strictObject({
  manages: z.boolean().meta({
    description: "Whether the member manages the channel from now on.",
  }),
});
export const chatMemberParamsSchema = chatChannelParamsSchema.extend({
  accountId: z.uuid(),
});

const reactionSchema = z.object({
  emoji: z.string(),
  count: z.int().meta({
    description: "How many people and agents reacted with it.",
  }),
  reacted: z.boolean().meta({
    description:
      "Whether the account is one of them in person, or for a token its agent.",
  }),
  people: z.array(chatParticipantSchema).meta({
    description: `The first ${CHAT_REACTION_PEOPLE_SHOWN} of them. All are in the reactions of the message.`,
  }),
});
const threadSummarySchema = z.object({
  replies: z.int().meta({ description: "At least 1, deleted ones left out." }),
  lastReplyAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  people: z.array(chatParticipantSchema).meta({
    description: `The first ${CHAT_THREAD_PEOPLE_SHOWN} who took part: whoever wrote the message or a reply, or was mentioned in one of them. An agent is among them only once it has written there.`,
  }),
});
const linkKind = z.enum(CHAT_LINK_KINDS);
const chatLinkSchema = z.object({
  kind: linkKind,
  id: z.uuid(),
  madeHere: z.boolean().meta({
    description: "Whether it is the task that was made from the message.",
  }),
});
const writtenFileShape = {
  id: z.uuid(),
  contentType: z.string().meta({
    description:
      "Determined by the server from the content, application/octet-stream when it is not clearly a known type.",
  }),
  size: z.int().meta({ description: "In bytes." }),
  scanStatus: scanStatusSchema.meta({
    description:
      "pending: the virus scan has no result yet, and only whoever uploaded the file gets its content. clean: scanned without a finding. unscanned: usable, but not known to be clean. blocked: malware, nobody gets the content.",
  }),
  hasPreview: z.boolean().meta({
    description:
      "Whether it is a picture that is released: GET /api/v1/files/{fileId}/content with disposition inline shows it to everybody who may read the message.",
  }),
};
const messageFileSchema = z.object({
  ...writtenFileShape,
  name: z.string().meta({
    description: "As uploaded. Untrusted, never use it as a path unchecked.",
  }),
});
const writtenFileSchema = z.object(writtenFileShape);
const messageShape = {
  id: z.uuid().meta({ description: "Chosen by the client that wrote it." }),
  threadId: z.uuid().nullable().meta({
    description:
      "Of a reply the message of the channel that it replies to. null for a message of the channel.",
  }),
  position: z.int().meta({
    description:
      "Its place in the channel, or of a reply in its thread, which it keeps. Counts up from 1. In a channel some are missing once the workspace no longer keeps their messages.",
  }),
  author: actorSchema
    .extend({
      agent: chatAgentSchema.meta({
        description: "Only with type agent: which one it was.",
      }),
    })
    .meta({
      description:
        "Whoever wrote it. type agent: an agent did, tokenName is its present name and account that of its person or, with workspaceAgent, of an agent of the workspace.",
    }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  editedAt: z
    .string()
    .nullable()
    .meta({ description: "Time of the last edit." }),
  deletedAt: z
    .string()
    .nullable()
    .meta({ description: "Set for a deleted message." }),
  version: z
    .int()
    .meta({ description: "Needed to change or delete the message." }),
  revision: z.int().meta({
    description:
      "Goes up with everything that happens to the message, also with its replies, reactions, the task that is made from it and the scan of its files, which the version does not count. Of two copies the one with the higher revision is newer.",
  }),
  thread: threadSummarySchema.nullable().meta({
    description:
      "The replies to a message of the channel. null while there is none, and for a reply.",
  }),
  reactions: z.array(reactionSchema).meta({
    description: "By emoji, in the order in which each came first.",
  }),
  links: z.array(chatLinkSchema).meta({
    description: `What the text names, in its order and each once, the first ${CHAT_LINKS_MAX}: tasks, pages, files, bases and boards of this workspace by their address in the app, by a reference like :ref[]{task="<id>"} or by a short id, outside of code. A short id only counts when it led whoever wrote it to a task, and only comes for whoever sees that. The task that was made from the message is the last one. A link gives no access and does not tell whether there is such an object: GET /api/v1/workspaces/{workspaceId}/chat-links tells what the account may know of it.`,
  }),
  mentions: z.array(chatPersonSchema).meta({
    description:
      "Whom the text mentions, by name, without its author. Any other mention in it had no effect, because its account could not read the channel, and is to be shown as text.",
  }),
  mentionedAgents: z
    .array(z.object({ id: z.uuid(), tokenName: z.string(), runningUntil }))
    .meta({
      description:
        "The agents that the text mentions, by name: tokenName is the present one of each, also of a deleted one.",
    }),
};
export const chatMessageSchema = z.object({
  ...messageShape,
  body: z
    .string()
    .nullable()
    .meta({
      description: `Markdown, null for a deleted message, may be empty for one with files. Untrusted content, sanitize it before rendering. A link to ${MENTION_PREFIX}<account id> mentions that account, one to ${AGENT_MENTION_PREFIX}<agent id> that agent. Their text is not checked.`,
    }),
  files: z.array(messageFileSchema).meta({
    description:
      "In the order in which they were attached. For everybody who may read the message, their content is at GET /api/v1/files/{fileId}/content. With the message they are gone. In the channel of a project or teamspace they are files of that place: they stay there, and one that is deleted or out of reach by now is left out here.",
  }),
});
const writtenChatMessageSchema = z
  .object({ ...messageShape, files: z.array(writtenFileSchema) })
  .meta({
    description:
      "The message without its text and the names of its files, because answers to writes are kept for a day.",
  });
export const CHAT_MESSAGE_FIELDS = Object.keys(chatMessageSchema.shape);
const messageList = listQuery(CHAT_MESSAGE_FIELDS, CHAT_MESSAGE_FIELDS);
export const chatMessageListQuerySchema = messageList
  .extend({
    before: z.coerce.number().int().min(1).optional().meta({
      description:
        "Only messages before this position, instead of cursor. This finds the place of a known message.",
    }),
    after: z.coerce.number().int().min(0).optional().meta({
      description:
        "Only messages after this position, those next to it, instead of before and cursor. This pages forwards, as long as hasNewer is true.",
    }),
  })
  .refine(
    ({ before, after, cursor }) =>
      [before, after, cursor].filter((one) => one !== undefined).length < 2,
    { message: "Name only one of before, after and cursor.", path: ["before"] },
  );
const { cursor: after, ...listParams } = messageList.shape;
const hasNewer = z.boolean().meta({
  description:
    "Whether others come after these. Always false without before, after and cursor.",
});
export const chatMessageChangesQuerySchema = z.strictObject({
  after: after.meta({
    description:
      "Opaque value of nextCursor from the previous call, or of changesCursor from the messages. Without it the answer has no entries, only the current cursor.",
  }),
  ...listParams,
});
const messageBody = z.string().meta({
  description: `Markdown in the form of a comment, at most ${COMMENT_MAX_LENGTH} characters. Empty only for a message with files. Mention a person with an inline link [@Name](${MENTION_PREFIX}<account id>), outside of code. Only the id counts, and only of those whom GET ${MENTIONABLE} lists, at most ${MAX_MENTIONS}. An agent is mentioned with [@Name](${AGENT_MENTION_PREFIX}<agent id>): the own ones and those of the workspace that GET ${MENTIONABLE_AGENTS} lists, for a token the other agents of its account and those of the workspace, as far as they read the channel. Any other mention stays text and is no error. Whoever is mentioned takes part in the thread. A person is told of it, see PUT ${CHANNEL}/notifications, and an agent finds it in its chat-inbox, but not what an agent writes after ten messages of agents in a row. What the text names comes back in links.`,
});
export const chatMessageCreationSchema = z.strictObject({
  id: z.uuid().meta({
    description:
      "A new random UUID. Sending the same one again never writes a second message.",
  }),
  body: messageBody,
  files: z
    .array(z.uuid())
    .default([])
    .meta({
      description: `At most ${CHAT_FILES_MAX} ids of files that the account has uploaded for this channel with POST ${CHANNEL}/files, each once and only in one message. Any other id answers 400, whatever is behind it, and so does every one with a token: it attaches nothing.`,
    }),
});
export const chatFileParamsSchema = chatChannelParamsSchema.extend({
  fileId: z.uuid(),
});
export const chatFileCopySchema = z
  .strictObject({
    projectId: z.uuid().optional().meta({ description: "The target project." }),
    teamspaceId: z
      .uuid()
      .optional()
      .meta({ description: "The target teamspace." }),
    folderId: z.uuid().nullable().default(null).meta({
      description: "A folder of that place, null for its top.",
    }),
  })
  .refine(
    ({ projectId, teamspaceId }) =>
      (projectId === undefined) !== (teamspaceId === undefined),
    "Send one of 'projectId' and 'teamspaceId'.",
  );
export const chatMessageChangeSchema = z.strictObject({
  version: versionField,
  body: messageBody,
});
export const chatMessageParamsSchema = chatChannelParamsSchema.extend({
  messageId: z.uuid(),
});
export const CHAT_REACTION_FIELDS = ["id", "name", "agent", "emoji"];
const emoji = z.string().max(64);
export const chatReactionListQuerySchema = listQuery(
  CHAT_REACTION_FIELDS,
  CHAT_REACTION_FIELDS,
).extend({
  emoji: emoji
    .optional()
    .meta({ description: "Only those who reacted with this one." }),
});
const microseconds = z.string().regex(/^\d{1,18}$/);
export const chatReactionCursorSchema = z.object({
  key: microseconds,
  id: z.uuid(),
  emoji,
  agent: z.uuid().or(z.literal("")).default(""),
});
export const chatReactionChangeSchema = z.strictObject({
  emoji: emoji.meta({
    description:
      "Exactly one emoji in the form that Unicode recommends (RGI), also with a skin tone, a flag or one that is joined from several. Any other text answers 400.",
  }),
  reacted: z.boolean().meta({
    description: "Whether the account reacts with it from now on.",
  }),
});

const readState = {
  readPosition: z.int().nullable().meta({
    description:
      "Up to which position the account has read the replies, 0 for none. null when it takes no part in the thread or is not in the channel, and for a token.",
  }),
  lastPosition: z.int().meta({
    description: "Position of the last reply, 0 when there is none.",
  }),
  unread: z.int().nullable().meta({
    description:
      "How many replies of others came after that, deleted ones left out. Those of its own agents count as well. null like readPosition.",
  }),
  counts: z.boolean().meta({
    description:
      "Whether they belong in the number at the chat, unless the channel is archived: not when the channel is muted, when the account wants to see no replies in the app, or in a conversation with one person or agent no direct messages, or when it takes no part. Never for a token.",
  }),
};
const threadReadSchema = z.object(readState);
export const channelOfMessage = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum([...CHAT_CHANNEL_KINDS, "place", "direct", "agent"]),
  archived: z.boolean(),
});
export const chatThreadSchema = z.object({
  id: z
    .uuid()
    .meta({ description: "Id of the message that the thread hangs on." }),
  channel: channelOfMessage,
  message: chatMessageSchema.meta({
    description: "The message that the thread hangs on, maybe deleted.",
  }),
  ...readState,
});
export const CHAT_THREAD_FIELDS = Object.keys(chatThreadSchema.shape);
export const chatThreadListQuerySchema = listQuery(
  CHAT_THREAD_FIELDS,
  CHAT_THREAD_FIELDS,
);
export const chatThreadCursorSchema = z.object({
  key: microseconds,
  id: z.uuid(),
});
export const chatConversationCursorSchema = chatThreadCursorSchema;
export const chatReadSchema = z.strictObject({
  position: z.int().min(0).meta({
    description:
      "Position of the last message that was read. Below what was read already it changes nothing, beyond the end it means the end.",
  }),
});

const backlinkSchema = z.object({
  id: z.uuid().meta({ description: "Id of the message." }),
  channel: channelOfMessage,
  message: chatMessageSchema.meta({
    description: "A message of the channel or a reply.",
  }),
});
export const CHAT_BACKLINK_FIELDS = Object.keys(backlinkSchema.shape);
export const chatBacklinkListQuerySchema = listQuery(
  CHAT_BACKLINK_FIELDS,
  CHAT_BACKLINK_FIELDS,
);
export const chatBacklinkCursorSchema = chatThreadCursorSchema;

const TARGET = `(?:${CHAT_LINK_KINDS.join("|")}):[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}`;
export const chatLinkQuerySchema = z.strictObject({
  targets: z
    .string()
    .regex(
      new RegExp(`^${TARGET}(?:,${TARGET}){0,${CHAT_LINK_TARGETS_MAX - 1}}$`),
      `Expected 1 to ${CHAT_LINK_TARGETS_MAX} targets like task:<id>, separated by commas.`,
    )
    .meta({
      description: `1 to ${CHAT_LINK_TARGETS_MAX} of the links of messages as kind:id, separated by commas.`,
    }),
});
const linkTargetSchema = z.object({
  kind: linkKind,
  id: z.uuid(),
  access: z.boolean().meta({
    description:
      "false: the account does not see it, or it is in the trash, gone, in another workspace or was never there. Nothing tells which, and every other field but kind and id is missing.",
  }),
  title: z.string().optional().meta({
    description: "Of a file, base or board its name. May be empty for a page.",
  }),
  href: z.string().optional().meta({
    description: "Path of its address in the app.",
  }),
  place: z.string().nullable().optional().meta({
    description:
      "Name of the project or teamspace of a page, board or task, null for others.",
  }),
  symbol: z
    .object({
      icon: z.string().nullable(),
      color: z.string().nullable(),
      imageId: z.uuid().nullable(),
    })
    .nullable()
    .optional()
    .meta({ description: "What was chosen for it, null without." }),
  shortId: z.string().nullable().optional().meta({
    description: "Of a task, such as WEB-12. null for others.",
  }),
  status: z
    .object({
      name: z.string(),
      color: z.string(),
      mark: z.enum(["open", "active", "review", "done", "discarded"]).meta({
        description: "The sign that the app shows for it.",
      }),
    })
    .nullable()
    .optional()
    .meta({ description: "Of a task. null for others." }),
  picture: z.string().nullable().optional().meta({
    description:
      "Of a board the path of its picture as it is now. null for others.",
  }),
});
export const chatTaskCreationSchema = z.strictObject({
  projectId: z.uuid().meta({
    description: "A project of the workspace in which the account may edit.",
  }),
});

export const trashedChatChannelSchema = z.object({
  id: z.uuid(),
  kind,
  name: z.string(),
  deletedAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  deletedBy: actorSchema.meta({
    description: "Always a person: who deleted it, or who left it last.",
  }),
  restorableUntil: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. After that it cannot be restored any more. null when the workspace keeps its trash without an end.",
  }),
  version: z.int().meta({ description: "Needed to restore it." }),
});
export const CHAT_TRASH_FIELDS = Object.keys(trashedChatChannelSchema.shape);
export const chatTrashListQuerySchema = listQuery(
  CHAT_TRASH_FIELDS,
  CHAT_TRASH_FIELDS,
);
export const chatTrashCursorSchema = z.object({
  key: microseconds,
  id: z.uuid(),
});

const IN_PERSON = "Needs a session, a token answers 403 token_not_allowed.";
const BY_LEVEL =
  "A token needs a level for the chat, without one it answers 403 token_not_allowed. It reaches the channels of the workspaces that it covers as a whole and those of the projects and teamspaces that it reaches, of conversations only the one between a person and its own agent. The token of an agent of the workspace reaches a private channel only while whoever created it is in it.";
const READING = `For a token from the level read for the chat. ${BY_LEVEL}`;
const WRITING = `For a token with the level write for the chat, whatever it may do elsewhere, with read it answers 403 token_read_only. ${BY_LEVEL}`;
const HIDDEN =
  "A private channel that the account is not in and a conversation of others, also of the account with another agent, answer 404 like one that does not exist.";
const MANAGED = "For whoever manages the channel.";

const CONVERSATIONS = "/api/v1/workspaces/{workspaceId}/chat-conversations";
const AGENTS = "/api/v1/workspaces/{workspaceId}/chat-agents";
const MEMBERS = `${CHANNEL}/members`;
const MESSAGES = `${CHANNEL}/messages`;
const MESSAGE = `${MESSAGES}/{messageId}`;
const REPLIES = `${MESSAGE}/replies`;
const NO_THREAD =
  "The message is one of the channel: a reply has no thread and answers 404.";
const IN_IT =
  "The account has to be in the channel, may comment in the place when it is that of one and can write to the other person or agent in a conversation, otherwise 403. An archived channel answers 409.";
/** Of what follows from the place or is between two. */
const NOT_FIXED =
  "The channel of a project or teamspace and a conversation with one person or agent answer 409.";

const RETENTION = "/api/v1/workspaces/{workspaceId}/chat-retention";
const retentionDays = z
  .int()
  .min(CHAT_RETENTION_MIN_DAYS)
  .max(CHAT_RETENTION_MAX_DAYS);
export const chatRetentionSchema = z.object({
  days: retentionDays.nullable().meta({
    description:
      "So many days a message stays after the last reply to it, or without one after it was written. null: without an end, which is the default.",
  }),
  next: z
    .object({
      days: retentionDays,
      from: z.string().meta({ description: "ISO 8601 in UTC." }),
    })
    .nullable()
    .meta({
      description:
        "A shorter time that an owner has chosen and from when on it counts. null without one.",
    }),
  version: z
    .int()
    .meta({ description: "Of all settings of the workspace together." }),
});
export const chatRetentionChangeSchema = z.strictObject({
  days: retentionDays
    .nullable()
    .meta({ description: "null keeps messages without an end." }),
  version: versionField,
  confirmed: z.int().min(0).max(2_147_483_647).optional().meta({
    description:
      "Needed for every shorter time: how many messages are lost by it, as the refusal told.",
  }),
});

/** The calls for the channel of a place, which are the same for both kinds. */
const placeChatEndpoints = (
  kind: "project" | "teamspace",
  path: string,
  params: Endpoint["params"],
): Endpoint[] => [
  {
    method: "GET",
    path,
    summary: `The chat channel of a ${kind}`,
    description: `For whoever sees the ${kind}. Its messages are read and written like those of any channel of the workspace. ${READING}`,
    params,
    responses: { 200: placeChatSchema },
  },
  {
    method: "PUT",
    path,
    summary: `Switch the chat channel of a ${kind} on or off`,
    description: `For whoever manages the ${kind}. It starts with the name of the ${kind}. Whoever sees the ${kind} reads the channel, whoever may comment there writes in it, guests of the workspace included, and whoever manages the ${kind} manages it. That follows the ${kind} at once, also when it is archived, deleted or restored. Switched off, the channel exists for nobody and nothing in it is lost, switching it on brings it back. As it was already, nothing happens. In a personal area, and to switch it on when archived, 409. ${IN_PERSON}`,
    params,
    body: placeChatChangeSchema,
    responses: { 200: placeChatSchema },
    errors: [409],
  },
];

export const chatEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: RETENTION,
    summary: "How long a workspace keeps the messages of the chat",
    description: `For everybody in the workspace, guests included. It counts for channels and direct conversations alike. When it changes, the changes of the workspace have an entry of type chat_retention. ${IN_PERSON}`,
    params: workspaceParamsSchema,
    responses: { 200: chatRetentionSchema },
  },
  {
    method: "PATCH",
    path: RETENTION,
    summary: "Change how long a workspace keeps the messages of the chat",
    description: `Needs to be an owner of the workspace and two-factor authentication. A shorter time counts seven days after this call, in next, and until then the app tells everybody who reads the chat. Each such call begins the seven days anew. A longer time or none counts at once and takes a shorter one back that does not count yet. A shorter time deletes messages for good, with their threads and the files that lie in no project or teamspace: without the right 'confirmed' nothing changes and the answer is 409 confirmation_required with their number in messages, those of private channels and direct conversations included and never told apart. From backups they go with these. The change is in the audit log, without that number. ${IN_PERSON}`,
    params: workspaceParamsSchema,
    body: chatRetentionChangeSchema,
    responses: { 200: chatRetentionSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: CHANNELS,
    summary: "The chat channels of a workspace",
    description: `Those the account may read, sorted by name, paged with limit and cursor: all open ones and the private ones it is in, for a guest only those it was invited to, and those of the projects and teamspaces it sees. One of these comes into the list once somebody has written in it, and leaves it when the account hides it. Conversations with one person or agent have a list of their own. Nothing tells whether there are others. Without fields only id, name, kind and joined are returned. ${READING}`,
    params: workspaceParamsSchema,
    query: chatChannelListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatChannelSchema.partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "POST",
    path: CHANNELS,
    summary: "Create a chat channel",
    description: `For everybody in the workspace but its guests. The account is in the channel and manages it. ${IN_PERSON}`,
    params: workspaceParamsSchema,
    body: chatChannelCreationSchema,
    responses: { 201: chatChannelSchema },
  },
  {
    method: "GET",
    path: CHANNEL,
    summary: "One chat channel",
    description: `${HIDDEN} ${READING}`,
    params: chatChannelParamsSchema,
    responses: { 200: chatChannelSchema },
  },
  {
    method: "PATCH",
    path: CHANNEL,
    summary: "Change a chat channel",
    description: `${MANAGED} Renames, describes, archives or brings back from the archive. The channel of a project or teamspace is archived with its place alone, otherwise 409, and a conversation with one person or agent always answers 409. Returns it with its new version. ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    body: chatChannelChangeSchema,
    responses: { 200: chatChannelSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: CHANNEL,
    right: "delete",
    summary: "Move a chat channel to the trash",
    description: `${MANAGED} It is gone for everybody at once. Until its time in the trash is over whoever managed it can restore it, an open one also whoever may manage the settings of the workspace. ${NOT_FIXED} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${CHANNEL}/restore`,
    summary: "Restore a chat channel from the trash",
    description: `Brings it back with everybody in it. Whoever left a private one last is in it again and manages it. 404 for one that is not in the trash or that the account may not restore. ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    body: chatChannelRestorationSchema,
    responses: { 200: chatChannelSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/trash/chat-channels",
    summary: "The deleted chat channels of a workspace",
    description: `Those the account may restore, the last deleted one first. Of private ones only those it managed or was the last to leave, for an owner as well. ${IN_PERSON}`,
    params: workspaceParamsSchema,
    query: chatTrashListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(trashedChatChannelSchema.partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "POST",
    path: `${CHANNEL}/join`,
    summary: "Join a chat channel",
    description: `For an open channel, for everybody in the workspace but its guests. An archived one answers 409. ${NOT_FIXED} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "POST",
    path: `${CHANNEL}/leave`,
    summary: "Leave a chat channel",
    description: `When the last manager leaves a private channel, whoever has been in it longest manages it from then on. A private one that nobody is left in goes into the trash, where only the account finds it. The general channel answers 409. ${NOT_FIXED} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "GET",
    path: MEMBERS,
    summary: "The members of a chat channel",
    description: `For everybody who may read the channel, sorted by name, paged with limit and cursor. The channel of a project or teamspace has none: ask for the members and groups of the place. Neither has a conversation, which names the other person or agent itself. ${HIDDEN} ${READING}`,
    params: chatChannelParamsSchema,
    query: chatMemberListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatMemberSchema.partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "POST",
    path: MEMBERS,
    summary: "Invite somebody to a chat channel",
    description: `The account of a member of the workspace, also of a guest or of an agent of the workspace, which is in the channel at once. Into the general channel only agents are invited, who come there no other way. Into an open channel everybody in it but guests invites, into a private one whoever manages it. ${NOT_FIXED} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    body: chatMemberCreationSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "GET",
    path: `${CHANNEL}/candidates`,
    summary: "Whom to invite to a chat channel",
    description: `Up to ${CHAT_CANDIDATES_MAX} members of the workspace who are not in the channel, by words of their name or that of one of their groups, the best match first, and after them up to as many of its agents. For whoever may invite and is no guest, otherwise 403. ${NOT_FIXED} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    query: chatCandidateQuerySchema,
    responses: { 200: z.object({ data: z.array(chatCandidateSchema) }) },
    errors: [409],
  },
  {
    method: "GET",
    path: MENTIONABLE,
    summary: "The people who can be mentioned in a chat channel",
    description: `By name: whoever may read the channel, of an open one everybody in the workspace but guests who were not invited to it. A guest gets only those who are in it. Accounts that are locked are left out. ${HIDDEN} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    query: mentionableListQuerySchema,
    responses: { 200: mentionableListSchema },
  },
  {
    method: "GET",
    path: MENTIONABLE_AGENTS,
    summary: "The agents that can be mentioned in a chat channel",
    description: `Up to ${CHAT_CANDIDATES_MAX}, the best match first or by name: the own ones and those of the workspace that have a valid token which reads this channel. Nothing tells of the agents of others. ${HIDDEN} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    query: chatAgentQuerySchema,
    responses: { 200: z.object({ data: z.array(chatAgentChoiceSchema) }) },
  },
  {
    method: "PATCH",
    path: `${MEMBERS}/{accountId}`,
    summary: "Make a member a manager of a chat channel, or no longer",
    description: `${MANAGED} A private channel keeps at least one manager who can sign in, otherwise 409. An agent of the workspace manages none and answers 409. ${NOT_FIXED} ${IN_PERSON}`,
    params: chatMemberParamsSchema,
    body: chatMemberChangeSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "DELETE",
    path: `${MEMBERS}/{accountId}`,
    summary: "Remove a member from a chat channel",
    description: `${MANAGED} The own account is removed as by leaving. Whoever was removed from an open channel may join again. The general channel answers 409, but for an agent. ${NOT_FIXED} ${IN_PERSON}`,
    params: chatMemberParamsSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "GET",
    path: MESSAGES,
    summary: "The messages of a chat channel",
    description: `For everybody who may read the channel, the last one first, paged with limit and cursor. Deleted ones are included, without their text. Replies are left out: a message tells in thread how many it has, and they are read with its replies. To follow a channel, take the messages first and then call the changes with changesCursor, so that nothing is missed. The stream of the changes in the workspace tells a person of new messages as they happen. ${HIDDEN} ${READING}`,
    params: chatChannelParamsSchema,
    query: chatMessageListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatMessageSchema.partial()),
        nextCursor,
        changesCursor: z.string().meta({
          description:
            "The 'after' of the changes that tells of everything written since this answer.",
        }),
        hasNewer,
      }),
    },
  },
  {
    method: "GET",
    path: `${MESSAGES}/changes`,
    summary: "What happened in a chat channel since a cursor",
    description: `Every message that was written, changed or deleted after the cursor, or whose replies or reactions became more or fewer, or that a task was made from, or one of whose files the virus scan has released or blocked, once and as it is now, in the order of the last thing that happened to it. Replies themselves are left out. Gapless, however many write at the same time. Replace what you hold under the same id. Messages that are gone because the workspace no longer keeps them do not come one by one, see expiredBefore. A cursor that this channel did not give answers 410 cursor_expired, then read the messages again. ${HIDDEN} ${READING}`,
    params: chatChannelParamsSchema,
    query: chatMessageChangesQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatMessageSchema.partial()),
        nextCursor: z.string().meta({
          description:
            "The 'after' of the next call, also when there is nothing new.",
        }),
        hasMore: z.boolean().meta({
          description: "Whether more entries are waiting already.",
        }),
        expiredBefore: z.string().nullable().meta({
          description:
            "ISO 8601 in UTC. A message goes with its thread, once the workspace no longer keeps its last reply. Once hasMore is false, let go of every message that you hold whose thread.lastReplyAt, or without a thread createdAt, is before this moment. null while nothing has gone.",
        }),
      }),
    },
    errors: [410],
  },
  {
    method: "POST",
    path: MESSAGES,
    summary: "Write a message in a chat channel",
    description: `With a text, with files or with both. ${IN_IT} 201 for a new message. When the account has written a message with this id here before, 200 with that one, which may be changed or deleted meanwhile, and nothing happens. An id that any other message has answers 409, for a person and its agent also one of each other. What is written with a token is by its agent. ${WRITING}`,
    params: chatChannelParamsSchema,
    body: chatMessageCreationSchema,
    responses: { 200: writtenChatMessageSchema, 201: writtenChatMessageSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${CHANNEL}/files`,
    summary: "Upload a file for a message of a chat channel",
    description: `Then send a message or reply with its id. Until then only the account knows of it, and after a day it is gone. ${FILE_UPLOAD_BODY} The file is scanned for malware first: until then only the account gets its content, and everybody who may read the message sees its name with the scanStatus pending. When the scan is done, the message comes with the changes of the channel. The file lies in no place: it is in no list, search or trash of files, and goes with its message. In the channel of a project or teamspace sending it makes it a file of that place instead, in the folder 'Chat' at its top, which is made when it is missing. ${IN_IT} ${HIDDEN} ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    query: fileCreationQuerySchema,
    body: "binary",
    responses: {
      201: writtenFileSchema.meta({
        description:
          "The file without its name, because answers to writes are kept for a day.",
      }),
    },
    errors: [409, 413, 507],
  },
  {
    method: "POST",
    path: `${CHANNEL}/files/{fileId}/copy`,
    summary: "Copy a file of a chat channel into a project or teamspace",
    description: `Not in the channel of a project or teamspace, whose files lie in a place already and answer 404 here. For everybody who may read the message of the file and edit in the target, which lies in the same workspace and is not archived. The copy is a new file of the account in that place, for everybody there, and stays when the message is deleted. A file that the virus scan has not released answers 409. 503 when the storage fails, and then nothing was created. ${HIDDEN} ${IN_PERSON}`,
    params: chatFileParamsSchema,
    body: chatFileCopySchema,
    responses: {
      201: z.object({ id: z.uuid().meta({ description: "Id of the copy." }) }),
    },
    errors: [409, 503, 507],
  },
  {
    method: "GET",
    path: MESSAGE,
    summary: "One message of a chat channel",
    description: `Or a reply in one of its threads. For everybody who may read the channel. ${HIDDEN} ${READING}`,
    params: chatMessageParamsSchema,
    responses: { 200: chatMessageSchema },
  },
  {
    method: "PATCH",
    path: MESSAGE,
    summary: "Change an own message",
    description: `Or an own reply. Only for whoever wrote it: neither does a person change what its agent wrote nor the other way round. The text before is not kept, and the files stay as they are. A deleted message answers 409. ${IN_IT} ${WRITING}`,
    params: chatMessageParamsSchema,
    body: chatMessageChangeSchema,
    responses: { 200: writtenChatMessageSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: MESSAGE,
    right: "delete",
    summary: "Delete a message",
    description: `Or a reply. For whoever wrote it, the person whose agent did, and whoever manages the channel in person. Its text, reactions, links, mentions and files are gone at once and for good, but what lies in a project or teamspace stays there. The message stays as deleted, and so does a task that was made from it. Its replies stay as well, and others may follow. ${IN_IT} ${WRITING}`,
    params: chatMessageParamsSchema,
    responses: { 200: writtenChatMessageSchema },
    versioned: true,
  },
  {
    method: "PUT",
    path: `${CHANNEL}/read`,
    summary: "Mark the messages of a chat channel as read",
    description: `Personal: nobody else learns of it, only the other streams of the account. The threads in it are read apart from it. For whoever is in the channel, otherwise 403. ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    body: chatReadSchema,
    responses: {
      200: chatChannelSchema.pick({
        readPosition: true,
        lastPosition: true,
        unread: true,
      }),
    },
  },
  {
    method: "PUT",
    path: `${CHANNEL}/hidden`,
    summary:
      "Hide the chat channel of a project or teamspace, or a conversation",
    description: `Takes it out of the own list, or back into it with false. Personal: nobody else learns of it, and the account reads and writes there as before. The channel of a project or teamspace stays hidden whatever is written, a conversation with one person or agent is back with the next message, which no event tells apart from the message. The other streams of the account get chat_read. Every other channel answers 409, leave it instead. ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    body: chatHiddenSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "PUT",
    path: `${CHANNEL}/notifications`,
    summary: "Choose what of a chat channel the account is told",
    description: `Personal: nobody else learns of it, and it ends with being in the channel. The events chat_mention, chat_direct and chat_reply in the settings of the notifications say where the account is told of them, chat_direct also of the messages of an agent in its conversation. What the own agents of the account write is told like what others write. Muted, the channel and its threads tell nothing and do not count at the chat. The other streams of the account get chat_read. For whoever is in the channel, otherwise 403. ${IN_PERSON}`,
    params: chatChannelParamsSchema,
    body: chatNotifySchema,
    responses: { 204: null },
  },
  {
    method: "GET",
    path: CONVERSATIONS,
    summary: "The conversations of the account with one person or agent",
    description: `Those with one other person of the workspace or with an agent, the one with the latest message first, paged with limit and cursor. Those without a message and those that the account has hidden are left out. They exist for nobody but the two, whatever else somebody may do in the workspace. Without fields only id, person, agent, unread and lastMessageAt are returned. ${IN_PERSON}`,
    params: workspaceParamsSchema,
    query: chatConversationListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatConversationSchema.partial()),
        nextCursor,
        unread: z.int().meta({
          description:
            "All unread messages in these conversations of the account that count, not only of this page, hidden ones left out.",
        }),
      }),
    },
  },
  {
    method: "PUT",
    path: `${CONVERSATIONS}/{accountId}`,
    summary: "Open the direct conversation with somebody",
    description: `Returns the one conversation with that person, a new one when there was none, and the answer does not tell which. Its id is that of a channel: messages, replies, reactions and reading work as in any channel, with nobody who could delete what somebody else wrote. The other person learns of it with the first message. A guest of the workspace writes only to people with whom it has a place or a channel in common at that moment, and only they write to it. Once the account can no longer write to the other person, because of that or because that person has left the workspace or is locked or deleted, the conversation stays readable and canWrite is false. 404 for everybody the account cannot write to, whatever the reason, unless there is a conversation it reads already. ${IN_PERSON}`,
    params: chatConversationParamsSchema,
    responses: { 200: chatConversationSchema },
  },
  {
    method: "GET",
    path: AGENTS,
    summary: "The agents that the account can write to",
    description: `Up to ${CHAT_CANDIDATES_MAX}, the best match first or by name: its own ones and those of the workspace, for a guest only those with which it has a place or a channel in common at that moment. Nothing tells of the agents of others. ${IN_PERSON}`,
    params: workspaceParamsSchema,
    query: chatAgentQuerySchema,
    responses: { 200: z.object({ data: z.array(writableChatAgentSchema) }) },
  },
  {
    method: "PUT",
    path: `${AGENTS}/{agentId}/conversation`,
    summary: "Open the conversation with an agent",
    description: `Returns the one conversation of the account with that agent, a new one when there was none, and the answer does not tell which. It works like a direct conversation and exists for the person in a session and for that agent alone, not for another agent of the same person, but whoever knows a token of an agent of the workspace can read as it. The other side learns of it with the first message. Once the agent is deleted, or a guest has nothing in common with it any more, the conversation stays readable and canWrite is false. 404 for every agent that the account cannot write to, whatever the reason, unless there is a conversation it reads already. For a token with the level write for the chat, which has to cover the workspace as a whole, agentId is the id of its own agent, see GET /api/v1/me, and the conversation the one with its person, or with whoever looks after an agent of the workspace. With everybody else such an agent only writes where it was written to.`,
    params: chatAgentParamsSchema,
    responses: { 200: chatConversationSchema },
  },
  ...placeChatEndpoints(
    "project",
    "/api/v1/projects/{projectId}/chat-channel",
    projectParamsSchema,
  ),
  ...placeChatEndpoints(
    "teamspace",
    "/api/v1/teamspaces/{teamspaceId}/chat-channel",
    teamspaceParamsSchema,
  ),
  {
    method: "GET",
    path: REPLIES,
    summary: "The replies to a message of a chat channel",
    description: `The thread of the message. For everybody who may read the channel, the last one first, paged like the messages of the channel, deleted ones included without their text. Empty when nobody has replied yet. Follow it like a channel, with changesCursor and the changes of the replies. ${NO_THREAD} ${HIDDEN} ${READING}`,
    params: chatMessageParamsSchema,
    query: chatMessageListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatMessageSchema.partial()),
        nextCursor,
        changesCursor: z.string().meta({
          description:
            "The 'after' of the changes that tells of everything that happened since this answer.",
        }),
        hasNewer,
      }),
    },
  },
  {
    method: "GET",
    path: `${REPLIES}/changes`,
    summary: "What happened to the replies to a message since a cursor",
    description: `Every reply that was written, changed or deleted after the cursor, or got or lost a reaction, or that a task was made from, or one of whose files the virus scan has released or blocked, once and as it is now, in the order of the last thing that happened to it. Gapless, however many write at the same time. A cursor that this thread did not give answers 410 cursor_expired, then read the replies again. ${NO_THREAD} ${HIDDEN} ${READING}`,
    params: chatMessageParamsSchema,
    query: chatMessageChangesQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatMessageSchema.partial()),
        nextCursor: z.string().meta({
          description:
            "The 'after' of the next call, also when there is nothing new.",
        }),
        hasMore: z.boolean().meta({
          description: "Whether more entries are waiting already.",
        }),
      }),
    },
    errors: [410],
  },
  {
    method: "POST",
    path: REPLIES,
    summary: "Reply to a message of a chat channel",
    description: `Also to a deleted one. The reply stands in the thread of the message, not in the channel, and makes that not unread. From then on the account takes part in the thread, or with a token its agent alone, and so do whoever wrote the message and whoever the reply mentions, in a conversation of two always both. A reply takes no replies and answers 409. After ten messages of agents in a row, the first message included and those that people have deleted left out, a thread takes none from an agent and answers 409 thread_needs_person until a person writes there, except in a conversation of a person and an agent. Changing and deleting it, and sending it again under its id, work as for a message of the channel. ${IN_IT} ${WRITING}`,
    params: chatMessageParamsSchema,
    body: chatMessageCreationSchema,
    responses: { 200: writtenChatMessageSchema, 201: writtenChatMessageSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${MESSAGE}/thread`,
    summary: "The thread of a message of a chat channel",
    description: `The message and how far the account has read its replies, also before there is one. For everybody who may read the channel. ${NO_THREAD} ${HIDDEN} ${READING}`,
    params: chatMessageParamsSchema,
    responses: { 200: chatThreadSchema },
  },
  {
    method: "PUT",
    path: `${MESSAGE}/thread/read`,
    summary: "Mark the replies in a thread as read",
    description: `Personal: nobody else learns of it, only the other streams of the account. For whoever takes no part in the thread nothing is kept, and the answer tells null. For whoever is in the channel, otherwise 403. ${NO_THREAD} ${IN_PERSON}`,
    params: chatMessageParamsSchema,
    body: chatReadSchema,
    responses: { 200: threadReadSchema },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/chat-threads",
    summary: "The threads that the account takes part in",
    description: `Those of all channels it is in, the one with the latest reply first, paged with limit and cursor. It takes part once it has written the message or a reply or was mentioned in one of them, and in every one of its conversations with one person or agent. Threads whose replies are all deleted are left out. ${IN_PERSON}`,
    params: workspaceParamsSchema,
    query: chatThreadListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(chatThreadSchema.partial()),
        nextCursor,
        unread: z.int().meta({
          description:
            "All unread replies in the threads of the account that count, not only of this page, those in archived channels left out.",
        }),
      }),
    },
  },
  {
    method: "GET",
    path: `${MESSAGE}/reactions`,
    summary: "Who reacted to a message",
    description: `Or to a reply: everybody with every emoji, or with one of them, the first reaction first, paged with limit and cursor. Somebody who reacted with several emojis comes once for each. For everybody who may read the channel. ${HIDDEN} ${READING}`,
    params: chatMessageParamsSchema,
    query: chatReactionListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(
          chatParticipantSchema.extend({ emoji: z.string() }).partial(),
        ),
        nextCursor,
      }),
    },
  },
  {
    method: "PUT",
    path: `${MESSAGE}/reactions`,
    summary: "React to a message, or no longer",
    description: `Or to a reply. One reaction for each person or agent and emoji: setting it twice or taking back what is not there changes nothing. It makes nothing unread. A message takes ${CHAT_REACTIONS_MAX} different emojis, another one answers 409, and so does a deleted message. ${IN_IT} ${WRITING}`,
    params: chatMessageParamsSchema,
    body: chatReactionChangeSchema,
    responses: { 200: writtenChatMessageSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/chat-links",
    summary: "What messages of the chat name",
    description: `What the account may know now of the targets in the links of messages, in the order they are asked for. A message does not change when something it names gets another title, status or place. So follow the changes of the workspace and ask again for a target when one names its id, and for all that are shown when one is of kind access_gained or access_lost or names a place, a symbol, a status or a workspace. ${READING}`,
    params: workspaceParamsSchema,
    query: chatLinkQuerySchema,
    responses: { 200: z.object({ data: z.array(linkTargetSchema) }) },
  },
  {
    method: "POST",
    path: `${MESSAGE}/task`,
    summary: "Make a task from a message",
    description: `Or from a reply, whoever wrote it. The task has the first line of the text as its title, without a text the name of the first file, and in its description the text and a link to the message, which only leads there for whoever may read the channel. The files stay with the message. It gets the first open status and the default values of the project. From then on the message names it in links, for whoever does not see it without access. Its text, version and time of the last edit stay. A message has one such task that is not in the trash: for another one the answer is 409 task_exists, with the task when the account sees it. It has to be able to edit in the project, otherwise 403, and a project that it does not see answers 400. A deleted message answers 409. ${IN_IT} ${IN_PERSON}`,
    params: chatMessageParamsSchema,
    body: chatTaskCreationSchema,
    responses: {
      201: z.object({
        id: z.uuid().meta({ description: "Id of the task." }),
        projectId: z.uuid(),
        message: writtenChatMessageSchema,
      }),
    },
    errors: [409],
  },
  ...(["task", "page"] as const).map((what): Endpoint => ({
    method: "GET",
    path: `/api/v1/${what}s/{${what}Id}/chat-messages`,
    summary: `The messages of the chat that name a ${what}`,
    description: `For everybody who sees the ${what}: messages and replies that link to it${what === "task" ? ", name it by a short id or that it was made from" : ""}, the last one first, paged with limit and cursor. Only from channels that the account may read, and nothing tells whether there are others. ${READING}`,
    params: what === "task" ? taskParamsSchema : pageParamsSchema,
    query: chatBacklinkListQuerySchema,
    responses: {
      200: z.object({ data: z.array(backlinkSchema.partial()), nextCursor }),
    },
  })),
];
