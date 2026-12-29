import {
  throwChatRefusal,
  toAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  CHAT_CHANNEL_CORE_FIELDS,
  chatChannelCreationSchema,
  chatChannelListQuerySchema,
  chatCursorSchema,
} from "@/lib/api/endpoints/chat";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { createChatChannel, listChatChannels } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(chatChannelListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, CHAT_CHANNEL_CORE_FIELDS);
    const page = await listChatChannels(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor, chatCursorSchema) : null,
      joined: query.joined && query.joined === "true",
      archive: query.archive,
      hidden: query.hidden === "true",
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((channel) => project(toAnswer(channel), fields)),
      page.next && encodeCursor(page.next),
    );
  },
);

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(chatChannelCreationSchema, request);
    const result = await createChatChannel(auth.actor, workspaceId, body);
    if (result.status !== "created") return throwChatRefusal(result);
    return Response.json(toAnswer(result.channel), { status: 201 });
  },
);
