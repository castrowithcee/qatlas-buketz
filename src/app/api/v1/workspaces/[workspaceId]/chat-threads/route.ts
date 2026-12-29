import { toThreadAnswer } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  CHAT_THREAD_FIELDS,
  chatThreadCursorSchema,
  chatThreadListQuerySchema,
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
import { listChatThreads } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(chatThreadListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, CHAT_THREAD_FIELDS);
    const page = await listChatThreads(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, chatThreadCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((thread) => project(toThreadAnswer(thread), fields)),
      page.next && encodeCursor(page.next),
      { unread: page.unread },
    );
  },
);
