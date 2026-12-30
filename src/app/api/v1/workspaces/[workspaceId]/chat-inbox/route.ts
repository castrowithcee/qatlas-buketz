import { authenticateRequest, authenticationError } from "@/lib/api/auth";
import {
  CHAT_INBOX_CORE_FIELDS,
  chatInboxQuerySchema,
} from "@/lib/api/endpoints/chat-inbox";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  confirmChatInbox,
  readChatInbox,
  type ChatInboxItem,
} from "@/lib/chat";
import { CHAT_INBOX_WAITS, waitForChatInbox } from "@/lib/sync/chat-inbox";
import { inboxCursor, readInboxCursor } from "./cursor";

export const dynamic = "force-dynamic";

/** Reverse proxies may close a connection that is silent for 60 seconds, see docs/reverse-proxy.md. */
const LONGEST_SILENCE_SECONDS = 55;

const toAnswer = ({ message, ...item }: ChatInboxItem) => ({
  ...item,
  threadId: message.threadId,
  author: message.author,
  createdAt: message.createdAt,
  editedAt: message.editedAt,
  files: message.files.map(({ name }) => name),
  links: message.links,
  mentions: message.mentions,
  mentionedAgents: message.mentionedAgents,
});

export const GET = apiRoute(
  { access: "chat" },
  async ({ request, auth, params, rest }) => {
    if (auth.via !== "token") throw errors.tokenOnly();
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(chatInboxQuerySchema, new URL(request.url));
    const { limit, wait } = query;
    const fields = selectFields(query.fields, CHAT_INBOX_CORE_FIELDS);
    const after =
      query.after === undefined
        ? null
        : readInboxCursor(workspaceId, query.after);
    if (query.after !== undefined && !after) throw errors.cursorExpired();

    let inbox = await readChatInbox(auth.actor, workspaceId, { after, limit });
    if (inbox.status === "ok" && after && after.seq > inbox.confirmed) {
      await confirmChatInbox(auth.actor, workspaceId, after.seq);
    }
    if (inbox.status === "ok" && inbox.items.length === 0 && wait > 0) {
      await rest();
      const waited = await waitForChatInbox(auth.actor, workspaceId, {
        ...{ before: inbox, limit },
        waitMs: Math.min(wait, LONGEST_SILENCE_SECONDS) * 1000,
        signal: request.signal,
        // As a new call would be answered.
        authenticate: async () => {
          const now = await authenticateRequest(request.headers);
          if (!now) throw await authenticationError(request.headers);
          if (now.via !== "token" || now.chat === "none") {
            throw errors.tokenWithoutChat();
          }
        },
      });
      if (!waited) {
        throw errors.rateLimited(
          5,
          { name: "concurrent_waits", value: CHAT_INBOX_WAITS },
          "Too many calls of this token are waiting at the same time.",
          "Or call without 'wait'.",
        );
      }
      inbox = waited;
    }
    if (inbox.status !== "ok") {
      throw inbox.status === "expired"
        ? errors.cursorExpired()
        : errors.notFound();
    }
    return listResponse(
      request,
      inbox.items.map((item) => project(toAnswer(item), fields)),
      inboxCursor(workspaceId, inbox),
      { hasMore: inbox.hasMore },
    );
  },
);
