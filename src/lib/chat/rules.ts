/**
 * What a channel may look like: named and described like a teamspace. Without database access, so
 * client components can use it too.
 */
export {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH as CHAT_CHANNEL_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH as CHAT_CHANNEL_NAME_MAX_LENGTH,
  normalizeTeamspaceDescription as normalizeChatChannelDescription,
  normalizeTeamspaceName as normalizeChatChannelName,
} from "@/lib/teamspaces/rules";

/** Never changes: everybody in the workspace but its guests reads an open one. */
export const CHAT_CHANNEL_KINDS = ["open", "private"] as const;
export type ChatChannelKind = (typeof CHAT_CHANNEL_KINDS)[number];

/** Between two, of which one can be an agent: nobody else reads it, and nothing about it can be changed. */
export const isConversationKind = (kind: string) =>
  kind === "direct" || kind === "agent";

export const CHAT_CHANNEL_ARCHIVE_FILTERS = [
  "active",
  "archived",
  "all",
] as const;
export type ChatChannelArchiveFilter =
  (typeof CHAT_CHANNEL_ARCHIVE_FILTERS)[number];

/**
 * What of a channel somebody is told: also every message on the phone, only what concerns the account, or nothing at
 * all. As in the database.
 */
export const CHAT_NOTIFY_LEVELS = ["all", "mentions", "muted"] as const;
export type ChatNotifyLevel = (typeof CHAT_NOTIFY_LEVELS)[number];

/** So many names of those who take part come with a message that has a thread. */
export const CHAT_THREAD_PEOPLE_SHOWN = 5;
/** So many names come with each emoji of a message. */
export const CHAT_REACTION_PEOPLE_SHOWN = 5;
/** So many different emojis a message takes. */
export const CHAT_REACTIONS_MAX = 20;

/** What a message can name, each with a card. */
export const CHAT_LINK_KINDS = [
  "page",
  "task",
  "file",
  "base",
  "board",
] as const;
export type ChatLinkKind = (typeof CHAT_LINK_KINDS)[number];
/** So many different ones of a message count. The rest is nothing but text. */
export const CHAT_LINKS_MAX = 20;
/** So many files a message takes, as the database checks. */
export const CHAT_FILES_MAX = 10;
/** So many targets one call looks up. */
export const CHAT_LINK_TARGETS_MAX = 100;
/** So much of a text comes along in the inbox of an agent, in UTF-16 units. The whole one is at the message itself. */
export const CHAT_INBOX_TEXT_LENGTH = 1000;

/** How long a workspace may keep its messages, unless it keeps them without an end. The longest are ten years. */
export const CHAT_RETENTION_MIN_DAYS = 30;
export const CHAT_RETENTION_MAX_DAYS = 3653;
