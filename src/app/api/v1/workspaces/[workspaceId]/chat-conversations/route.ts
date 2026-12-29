import { toConversationAnswer } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  CHAT_CONVERSATION_CORE_FIELDS,
  chatConversationCursorSchema,
  chatConversationListQuerySchema,
} from "@/lib/api/endpoints/chat";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listChatConversations } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      chatConversationListQuerySchema,
      new URL(request.url),
    );
    const selected = selectFields(fields, CHAT_CONVERSATION_CORE_FIELDS);
    const page = await listChatConversations(auth.actor, workspaceId, {
      limit,
      after: cursor ? decodeCursor(cursor, chatConversationCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((item) => project(toConversationAnswer(item), selected)),
      page.next && encodeCursor(page.next),
      { unread: page.unread },
    );
  },
);
