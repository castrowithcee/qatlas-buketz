import { chatBacklinksResponse } from "@/app/api/v1/chat-backlinks";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    return chatBacklinksResponse(request, auth.actor, "page", pageId);
  },
);
