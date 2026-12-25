import { throwBaseAppRefusal } from "@/app/api/v1/bases/[baseId]/apps/answer";
import { baseAppPageCreationSchema } from "@/lib/api/endpoints/apps";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { createAppPage } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId } = parseInput(baseParamsSchema, params, "parameter");
    const input = await parseBody(baseAppPageCreationSchema, request);
    const result = await createAppPage(auth.actor, baseId, input);
    if (result.status !== "created") return throwBaseAppRefusal(result);
    return Response.json({ page: result.page }, { status: 201 });
  },
);
