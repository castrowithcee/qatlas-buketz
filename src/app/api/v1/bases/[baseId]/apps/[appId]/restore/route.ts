import { throwBaseAppRefusal } from "@/app/api/v1/bases/[baseId]/apps/answer";
import { baseAppParamsSchema } from "@/lib/api/endpoints/apps";
import { baseRestorationSchema } from "@/lib/api/endpoints/base-trash";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreBaseApp } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(baseRestorationSchema, request);
    const result = await restoreBaseApp(
      auth.actor,
      baseId,
      appId,
      requestedVersion(request, version),
    );
    if (result.status !== "restored") return throwBaseAppRefusal(result);
    return Response.json(result.app);
  },
);
