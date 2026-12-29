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

export const CHAT_CHANNEL_ARCHIVE_FILTERS = [
  "active",
  "archived",
  "all",
] as const;
export type ChatChannelArchiveFilter =
  (typeof CHAT_CHANNEL_ARCHIVE_FILTERS)[number];
