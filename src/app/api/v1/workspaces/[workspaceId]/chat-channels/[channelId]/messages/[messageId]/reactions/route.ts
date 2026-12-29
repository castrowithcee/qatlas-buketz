import {
  throwChatRefusal,
  toWriteAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  CHAT_REACTION_FIELDS,
  chatMessageParamsSchema,
  chatReactionChangeSchema,
  chatReactionCursorSchema,
  chatReactionListQuerySchema,
} from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listChatReactions, setChatReaction } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, messageId } = parseInput(
      chatMessageParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(chatReactionListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, CHAT_REACTION_FIELDS);
    const page = await listChatReactions(
      auth.actor,
      workspaceId,
      channelId,
      messageId,
      {
        emoji: query.emoji,
        limit: query.limit,
        after: query.cursor
          ? decodeCursor(query.cursor, chatReactionCursorSchema)
          : null,
      },
    );
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((reaction) => project(reaction, fields)),
      page.next && encodeCursor(page.next),
    );
  },
);

export const PUT = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, messageId } = parseInput(
      chatMessageParamsSchema,
      params,
      "parameter",
    );
    const reaction = await parseBody(chatReactionChangeSchema, request);
    const result = await setChatReaction(
      auth.actor,
      workspaceId,
      channelId,
      messageId,
      reaction,
    );
    if (result.status !== "changed") return throwChatRefusal(result);
    return Response.json(toWriteAnswer(result.message));
  },
);
