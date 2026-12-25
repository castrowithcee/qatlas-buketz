import { basePageViewCreationSchema } from "@/lib/api/endpoints/base-views";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { basePageViewRefusal } from "@/app/api/v1/bases/answer";
import { createBasePageView } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const body = await parseBody(basePageViewCreationSchema, request);
    const result = await createBasePageView(auth.actor, pageId, body);
    if (result.status !== "created") throw basePageViewRefusal(result);
    return Response.json(result.view, { status: 201 });
  },
);
