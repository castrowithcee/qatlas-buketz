import { chatLinkQuerySchema } from "@/lib/api/endpoints/chat";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { readChatLinkTargets, type ChatLinkKind } from "@/lib/chat";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { targets } = parseQuery(chatLinkQuerySchema, new URL(request.url));
    const data = await readChatLinkTargets(
      auth.actor,
      workspaceId,
      targets.split(",").map((target) => {
        const [kind, id] = target.split(":") as [ChatLinkKind, string];
        return { kind, id };
      }),
    );
    if (!data) throw errors.notFound();
    return Response.json({ data });
  },
);
