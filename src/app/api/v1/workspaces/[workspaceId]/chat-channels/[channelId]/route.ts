import {
  throwChatRefusal,
  toAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatChannelChangeSchema,
  chatChannelParamsSchema,
} from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  changeChatChannel,
  deleteChatChannel,
  getChatChannel,
} from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth, params }) => {
  const { workspaceId, channelId } = parseInput(
    chatChannelParamsSchema,
    params,
    "parameter",
  );
  const channel = await getChatChannel(auth.actor, workspaceId, channelId);
  if (!channel) throw errors.notFound();
  return Response.json(toAnswer(channel));
});

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      chatChannelChangeSchema,
      request,
    );
    const result = await changeChatChannel(auth.actor, workspaceId, channelId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") return throwChatRefusal(result);
    return Response.json(toAnswer(result.channel));
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteChatChannel(
      auth.actor,
      workspaceId,
      channelId,
      requestedVersion(request),
    );
    if (result.status !== "deleted") return throwChatRefusal(result);
    return new Response(null, { status: 204 });
  },
);
