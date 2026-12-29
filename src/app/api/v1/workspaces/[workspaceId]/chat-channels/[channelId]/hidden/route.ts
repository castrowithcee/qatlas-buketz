import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatChannelParamsSchema,
  chatHiddenSchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { hideChatChannel } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const { hidden } = await parseBody(chatHiddenSchema, request);
    const result = await hideChatChannel(
      auth.actor,
      workspaceId,
      channelId,
      hidden,
    );
    if (result.status !== "hidden") return throwChatRefusal(result);
    return new Response(null, { status: 204 });
  },
);
