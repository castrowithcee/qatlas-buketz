import {
  CHAT_TRASH_FIELDS,
  chatTrashCursorSchema,
  chatTrashListQuerySchema,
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
import { listTrashedChatChannels } from "@/lib/chat";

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
      chatTrashListQuerySchema,
      new URL(request.url),
    );
    const page = await listTrashedChatChannels(auth.actor, workspaceId, {
      limit,
      after: cursor ? decodeCursor(cursor, chatTrashCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const selected = selectFields(fields, CHAT_TRASH_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);
