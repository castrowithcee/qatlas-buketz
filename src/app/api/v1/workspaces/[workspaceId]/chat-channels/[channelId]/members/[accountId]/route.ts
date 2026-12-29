import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatMemberChangeSchema,
  chatMemberParamsSchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeChatManager, removeFromChatChannel } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, accountId } = parseInput(
      chatMemberParamsSchema,
      params,
      "parameter",
    );
    const { manages } = await parseBody(chatMemberChangeSchema, request);
    const result = await changeChatManager(
      auth.actor,
      workspaceId,
      channelId,
      accountId,
      manages,
    );
    if (result.status !== "changed") return throwChatRefusal(result);
    return new Response(null, { status: 204 });
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { workspaceId, channelId, accountId } = parseInput(
      chatMemberParamsSchema,
      params,
      "parameter",
    );
    const result = await removeFromChatChannel(
      auth.actor,
      workspaceId,
      channelId,
      accountId,
    );
    if (result.status !== "ended") return throwChatRefusal(result);
    return new Response(null, { status: 204 });
  },
);
