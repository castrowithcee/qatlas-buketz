import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatChannelParamsSchema,
  chatReadSchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { readChatChannel } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const { position } = await parseBody(chatReadSchema, request);
    const result = await readChatChannel(
      auth.actor,
      workspaceId,
      channelId,
      position,
    );
    if (result.status !== "read") return throwChatRefusal(result);
    const { readPosition, lastPosition, unread } = result.channel;
    return Response.json({ readPosition, lastPosition, unread });
  },
);
