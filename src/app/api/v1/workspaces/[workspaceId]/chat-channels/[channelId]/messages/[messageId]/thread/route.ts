import { toThreadAnswer } from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import { chatMessageParamsSchema } from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getChatThread } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "session" }, async ({ auth, params }) => {
  const { workspaceId, channelId, messageId } = parseInput(
    chatMessageParamsSchema,
    params,
    "parameter",
  );
  const thread = await getChatThread(
    auth.actor,
    workspaceId,
    channelId,
    messageId,
  );
  if (!thread) throw errors.notFound();
  return Response.json(toThreadAnswer(thread));
});
