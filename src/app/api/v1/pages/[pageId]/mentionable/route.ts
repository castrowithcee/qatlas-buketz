import { mentionableResponse } from "@/app/api/v1/mentionable";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  return mentionableResponse(request, auth.actor, { kind: "page", id: pageId });
});
