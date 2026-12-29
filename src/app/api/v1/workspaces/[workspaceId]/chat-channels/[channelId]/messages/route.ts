import {
  throwChatRefusal,
  toMessageAnswer,
  toWriteAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatCursor,
  readChatCursor,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/cursor";
import {
  CHAT_MESSAGE_FIELDS,
  chatChannelParamsSchema,
  chatMessageCreationSchema,
  chatMessageListQuerySchema,
} from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  invalidCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listChatMessages, writeChatMessage } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(chatMessageListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, CHAT_MESSAGE_FIELDS);
    const before =
      query.cursor === undefined
        ? (query.before ?? null)
        : readChatCursor("older", channelId, query.cursor);
    if (query.cursor !== undefined && before === null) throw invalidCursor();
    const page = await listChatMessages(auth.actor, workspaceId, channelId, {
      limit: query.limit,
      before,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((message) => project(toMessageAnswer(message), fields)),
      page.next === null ? null : chatCursor("older", channelId, page.next),
      { changesCursor: chatCursor("changes", channelId, page.seq) },
    );
  },
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const message = await parseBody(chatMessageCreationSchema, request);
    const result = await writeChatMessage(
      auth.actor,
      workspaceId,
      channelId,
      message,
    );
    if (result.status !== "created" && result.status !== "existing") {
      return throwChatRefusal(result);
    }
    return Response.json(toWriteAnswer(result.message), {
      status: result.status === "created" ? 201 : 200,
    });
  },
);
