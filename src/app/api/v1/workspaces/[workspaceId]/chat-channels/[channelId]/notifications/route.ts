import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatChannelParamsSchema,
  chatNotifySchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { setChatNotify } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const { notify } = await parseBody(chatNotifySchema, request);
    const result = await setChatNotify(
      auth.actor,
      workspaceId,
      channelId,
      notify,
    );
    if (result.status !== "set") return throwChatRefusal(result);
    return new Response(null, { status: 204 });
  },
);
