import {
  CHAT_CANDIDATES_MAX,
  chatAgentQuerySchema,
} from "@/lib/api/endpoints/chat";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { findWritableChatAgents } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { q } = parseQuery(chatAgentQuerySchema, new URL(request.url));
    const agents = await findWritableChatAgents(auth.actor, workspaceId, {
      text: q,
      limit: CHAT_CANDIDATES_MAX,
    });
    if (!agents) throw errors.notFound();
    return Response.json({ data: agents });
  },
);
