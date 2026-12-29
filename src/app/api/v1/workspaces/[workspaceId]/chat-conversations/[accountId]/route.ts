import {
  throwChatRefusal,
  toConversationAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import { chatConversationParamsSchema } from "@/lib/api/endpoints/chat";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { openChatConversation } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const PUT = apiRoute({ access: "session" }, async ({ auth, params }) => {
  const { workspaceId, accountId } = parseInput(
    chatConversationParamsSchema,
    params,
    "parameter",
  );
  const result = await openChatConversation(auth.actor, workspaceId, accountId);
  if (result.status !== "opened") return throwChatRefusal(result);
  return Response.json(toConversationAnswer(result.conversation));
});
