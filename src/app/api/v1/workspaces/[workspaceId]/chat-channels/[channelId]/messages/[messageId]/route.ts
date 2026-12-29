import {
  throwChatRefusal,
  toMessageAnswer,
  toWriteAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatMessageChangeSchema,
  chatMessageParamsSchema,
} from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeChatMessage,
  deleteChatMessage,
  getChatMessage,
} from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth, params }) => {
  const { workspaceId, channelId, messageId } = parseInput(
    chatMessageParamsSchema,
    params,
    "parameter",
  );
  const message = await getChatMessage(
    auth.actor,
    workspaceId,
    channelId,
    messageId,
  );
  if (!message) throw errors.notFound();
  return Response.json(toMessageAnswer(message));
});

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, messageId } = parseInput(
      chatMessageParamsSchema,
      params,
      "parameter",
    );
    const { version, body } = await parseBody(chatMessageChangeSchema, request);
    const result = await changeChatMessage(
      auth.actor,
      workspaceId,
      channelId,
      messageId,
      { body, version: requestedVersion(request, version) },
    );
    if (result.status !== "changed") return throwChatRefusal(result);
    return Response.json(toWriteAnswer(result.message));
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, messageId } = parseInput(
      chatMessageParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteChatMessage(
      auth.actor,
      workspaceId,
      channelId,
      messageId,
      requestedVersion(request),
    );
    if (result.status !== "deleted") return throwChatRefusal(result);
    return Response.json(toWriteAnswer(result.message));
  },
);
