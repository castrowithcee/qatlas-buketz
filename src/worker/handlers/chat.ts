import { deleteOldChatInboxEntries, purgeChatChannels } from "@/lib/chat";
import type { JobHandlers } from "../registry";

export const chatHandlers: JobHandlers = {
  "chat_channels.purge": (_payload, _lastAttempt, stopping) =>
    purgeChatChannels(stopping),
  "chat_inbox.cleanup": deleteOldChatInboxEntries,
};
