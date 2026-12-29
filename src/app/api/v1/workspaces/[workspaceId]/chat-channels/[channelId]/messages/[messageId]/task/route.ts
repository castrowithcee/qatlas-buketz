import {
  throwChatRefusal,
  toWriteAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import {
  chatMessageParamsSchema,
  chatTaskCreationSchema,
} from "@/lib/api/endpoints/chat";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { createTaskFromChatMessage } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId, messageId } = parseInput(
      chatMessageParamsSchema,
      params,
      "parameter",
    );
    const { projectId } = await parseBody(chatTaskCreationSchema, request);
    const result = await createTaskFromChatMessage(
      auth.actor,
      workspaceId,
      channelId,
      messageId,
      projectId,
    );
    if (result.status !== "created") return throwChatRefusal(result);
    // Without the title, as the answer is kept for a day.
    return Response.json(
      {
        id: result.taskId,
        projectId: result.projectId,
        message: toWriteAnswer(result.message),
      },
      { status: 201 },
    );
  },
);
