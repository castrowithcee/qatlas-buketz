import { toMessageAnswer } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatCursor,
  readChatCursor,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/cursor";
import {
  CHAT_MESSAGE_FIELDS,
  chatMessageChangesQuerySchema,
  chatMessageParamsSchema,
} from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listChatReplyChanges } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, messageId } = parseInput(
      chatMessageParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      chatMessageChangesQuerySchema,
      new URL(request.url),
    );
    const fields = selectFields(query.fields, CHAT_MESSAGE_FIELDS);
    const after =
      query.after === undefined
        ? null
        : readChatCursor("changes", messageId, query.after);
    const result = await listChatReplyChanges(
      auth.actor,
      workspaceId,
      channelId,
      messageId,
      { after, limit: query.limit },
    );
    if (result.status === "not_found") throw errors.notFound();
    if (
      result.status === "expired" ||
      (query.after !== undefined && after === null)
    ) {
      throw errors.cursorExpired();
    }
    return listResponse(
      request,
      result.items.map((message) => project(toMessageAnswer(message), fields)),
      chatCursor("changes", messageId, result.seq),
      { hasMore: result.hasMore },
    );
  },
);
