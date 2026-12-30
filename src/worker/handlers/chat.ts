import {
  CHAT_RETENTION_JOB,
  purgeChatChannels,
  purgeExpiredChatMessages,
} from "@/lib/chat";
import type { JobHandlers } from "../registry";

export const chatHandlers: JobHandlers = {
  "chat_channels.purge": (_payload, _lastAttempt, stopping) =>
    purgeChatChannels(stopping),
  [CHAT_RETENTION_JOB]: (_payload, _lastAttempt, stopping) =>
    purgeExpiredChatMessages(stopping),
};
