import { throwChatRefusal } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  CHAT_CANDIDATES_MAX,
  chatCandidateQuerySchema,
  chatChannelParamsSchema,
} from "@/lib/api/endpoints/chat";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { findChatChannelCandidates } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const { search } = parseQuery(
      chatCandidateQuerySchema,
      new URL(request.url),
    );
    const result = await findChatChannelCandidates(
      auth.actor,
      workspaceId,
      channelId,
      { search, limit: CHAT_CANDIDATES_MAX },
    );
    if (result.status !== "ok") return throwChatRefusal(result);
    return Response.json({ data: result.candidates });
  },
);
