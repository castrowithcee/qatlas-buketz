import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import { chatChannelParamsSchema } from "@/lib/api/endpoints/chat";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { leaveChatChannel } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const result = await leaveChatChannel(auth.actor, workspaceId, channelId);
    if (result.status !== "ended") return throwChatRefusal(result);
    return new Response(null, { status: 204 });
  },
);
