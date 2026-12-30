import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatMessageParamsSchema,
  chatReadSchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { readChatThread } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, messageId } = parseInput(
      chatMessageParamsSchema,
      params,
      "parameter",
    );
    const { position } = await parseBody(chatReadSchema, request);
    const result = await readChatThread(
      auth.actor,
      workspaceId,
      channelId,
      messageId,
      position,
    );
    if (result.status !== "read") return throwChatRefusal(result);
    const { readPosition, lastPosition, unread, counts } = result.thread;
    return Response.json({ readPosition, lastPosition, unread, counts });
  },
);
