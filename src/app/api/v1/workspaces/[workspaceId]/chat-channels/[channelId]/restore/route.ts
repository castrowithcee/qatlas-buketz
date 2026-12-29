import {
  throwChatRefusal,
  toAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatChannelParamsSchema,
  chatChannelRestorationSchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreChatChannel } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(chatChannelRestorationSchema, request);
    const result = await restoreChatChannel(
      auth.actor,
      workspaceId,
      channelId,
      requestedVersion(request, version),
    );
    if (result.status !== "restored") return throwChatRefusal(result);
    return Response.json(toAnswer(result.channel));
  },
);
