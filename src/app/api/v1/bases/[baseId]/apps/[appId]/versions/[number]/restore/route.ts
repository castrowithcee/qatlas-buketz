import { throwBaseAppRefusal } from "@/app/api/v1/bases/[baseId]/apps/answer";
import {
  baseAppDraftVersionSchema,
  baseAppVersionParamsSchema,
} from "@/lib/api/endpoints/apps";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreBaseAppVersion } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId, number } = parseInput(
      baseAppVersionParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(baseAppDraftVersionSchema, request);
    const result = await restoreBaseAppVersion(
      auth.actor,
      baseId,
      appId,
      number,
      { version: requestedVersion(request, version) },
    );
    if (result.status !== "saved") return throwBaseAppRefusal(result);
    const { version: now, gaps } = result.draft;
    return Response.json({ version: now, gaps });
  },
);
