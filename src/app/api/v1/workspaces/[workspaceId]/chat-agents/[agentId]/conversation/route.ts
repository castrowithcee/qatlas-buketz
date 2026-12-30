import {
  throwChatRefusal,
  toConversationAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import { chatAgentParamsSchema } from "@/lib/api/endpoints/chat";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { openAgentConversation } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const PUT = apiRoute({ access: "chat" }, async ({ auth, params }) => {
  const { workspaceId, agentId } = parseInput(
    chatAgentParamsSchema,
    params,
    "parameter",
  );
  const result = await openAgentConversation(auth.actor, workspaceId, agentId);
  if (result.status !== "opened") return throwChatRefusal(result);
  return Response.json(toConversationAnswer(result.conversation));
});
