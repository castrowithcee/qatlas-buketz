import { mentionableResponse } from "@/app/api/v1/mentionable";
import { chatChannelParamsSchema } from "@/lib/api/endpoints/chat";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getChatChannel } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId, channelId } = parseInput(
      chatChannelParamsSchema,
      params,
      "parameter",
    );
    if (!(await getChatChannel(auth.actor, workspaceId, channelId))) {
      throw errors.notFound();
    }
    return mentionableResponse(request, auth.actor, {
      kind: "chat_channel",
      id: channelId,
    });
  },
);
