import {
  CHAT_CANDIDATES_MAX,
  chatAgentQuerySchema,
  chatChannelParamsSchema,
} from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { findMentionableChatAgents, getChatChannel } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    const { q } = parseQuery(chatAgentQuerySchema, new URL(request.url));
    if (!(await getChatChannel(auth.actor, workspaceId, channelId))) {
      throw errors.notFound();
    }
    const agents = await findMentionableChatAgents(auth.actor, channelId, {
      text: q,
      limit: CHAT_CANDIDATES_MAX,
    });
    return Response.json({ data: agents });
  },
);
