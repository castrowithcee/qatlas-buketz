import { toMessageAnswer } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatCursor,
  readChatCursor,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/cursor";
import {
  CHAT_MESSAGE_FIELDS,
  chatChannelParamsSchema,
  chatMessageChangesQuerySchema,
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
import { listChatMessageChanges } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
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
        : readChatCursor("changes", channelId, query.after);
    const result = await listChatMessageChanges(
      auth.actor,
      workspaceId,
      channelId,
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
      chatCursor("changes", channelId, result.seq),
      { hasMore: result.hasMore, expiredBefore: result.expiredBefore },
    );
  },
);
