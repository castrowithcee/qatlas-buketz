import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  CHAT_MEMBER_FIELDS,
  chatChannelParamsSchema,
  chatCursorSchema,
  chatMemberCreationSchema,
  chatMemberListQuerySchema,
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
import { inviteToChatChannel, listChatChannelMembers } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(chatMemberListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, CHAT_MEMBER_FIELDS);
    const page = await listChatChannelMembers(
      auth.actor,
      workspaceId,
      channelId,
      {
        text: query.q,
        ids: query.id,
        limit: query.limit,
        after: query.cursor
          ? decodeCursor(query.cursor, chatCursorSchema)
          : null,
      },
    );
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map(({ userId, ...rest }) =>
        project({ id: userId, ...rest }, fields),
      ),
      page.next && encodeCursor(page.next),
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
    const { accountId } = await parseBody(chatMemberCreationSchema, request);
    const result = await inviteToChatChannel(
      auth.actor,
      workspaceId,
      channelId,
      accountId,
    );
    if (result.status !== "invited") return throwChatRefusal(result);
    return new Response(null, { status: 204 });
  },
);
