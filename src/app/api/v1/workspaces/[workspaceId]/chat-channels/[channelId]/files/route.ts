import { answerContent } from "@/app/api/v1/files/upload";
import {
  throwChatRefusal,
  toFileAnswer,
} from "@/app/api/v1/workspaces/[workspaceId]/chat-channels/answer";
import { chatChannelParamsSchema } from "@/lib/api/endpoints/chat";
import { fileCreationQuerySchema } from "@/lib/api/endpoints/dateien";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { beginChatFile, releaseChatFile } from "@/lib/chat";

export const dynamic = "force-dynamic";

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "session", idempotent: "upload" },
  (context) => {
    const { actor } = context.auth;
    return answerContent(context, {
      readTarget: () => ({
        ...parseInput(chatChannelParamsSchema, context.params, "parameter"),
        ...parseQuery(fileCreationQuerySchema, new URL(context.request.url)),
      }),
      begin: async ({ workspaceId, channelId, name }, size) => {
        const result = await beginChatFile(actor, workspaceId, channelId, {
          name,
          size,
        });
        return result.status === "begun" ? result : throwChatRefusal(result);
      },
      release: async (upload, content) => {
        const result = await releaseChatFile(actor, upload, content);
        return result.status === "released"
          ? { status: "released", body: toFileAnswer(result.file) }
          : throwChatRefusal(result);
      },
    });
  },
);
