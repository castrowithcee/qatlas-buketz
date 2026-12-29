import { toThreadAnswer } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  CHAT_BACKLINK_FIELDS,
  chatBacklinkCursorSchema,
  chatBacklinkListQuerySchema,
} from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { Actor } from "@/lib/auth/actor";
import { listChatBacklinks } from "@/lib/chat";

/** The messages of the chat that name a task or page. */
export async function chatBacklinksResponse(
  request: Request,
  actor: Actor,
  kind: "task" | "page",
  id: string,
): Promise<Response> {
  const query = parseQuery(chatBacklinkListQuerySchema, new URL(request.url));
  const fields = selectFields(query.fields, CHAT_BACKLINK_FIELDS);
  const page = await listChatBacklinks(actor, kind, id, {
    limit: query.limit,
    after: query.cursor
      ? decodeCursor(query.cursor, chatBacklinkCursorSchema)
      : null,
  });
  if (!page) throw errors.notFound();
  return listResponse(
    request,
    page.items.map((item) => project(toThreadAnswer(item), fields)),
    page.next && encodeCursor(page.next),
  );
}
