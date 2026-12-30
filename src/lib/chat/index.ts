/**
 * Channels of a workspace, who is in them and what they write, reply and react with. Everybody but the guests reads an open one and writes
 * after joining. A private one exists only for those in it, not even for an owner: whatever refuses,
 * lists, counts or tells of a change treats it like one that is not there. That of a project or
 * teamspace has the people and rights of its place (./places.ts), a direct conversation is between
 * two people and exists only for them (./direct.ts), and so does one between a person and an agent (./agents.ts). A token reads and writes in channels as far as its level for the
 * chat, its restriction and its account go, as its agent, has an inbox of what concerns it (./inbox.ts), and does nothing else here. The database decides all of this once more, see app.readable_chat_channels, app.writable_chat_channels
 * and app.manages_chat_channel.
 */
export * from "./agents";
export * from "./backlinks";
export * from "./channels";
export * from "./direct";
export * from "./export";
export * from "./files";
export * from "./inbox";
export * from "./link-targets";
export * from "./members";
export * from "./message-task";
export * from "./messages";
export * from "./notify";
export * from "./places";
export * from "./purge";
export * from "./reactions";
export * from "./retention";
export * from "./rules";
export * from "./threads";
export * from "./trash";
export type {
  ChatChannel,
  ChatCursor,
  ChatFile,
  ChatLink,
  ChatMessage,
  ChatParticipant,
  ChatPerson,
  ChatReactionSummary,
  ChatThreadSummary,
  ChatAgent,
  MentionedChatAgent,
} from "./shared";
