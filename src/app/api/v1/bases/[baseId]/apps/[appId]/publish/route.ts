import { throwBaseAppRefusal } from "@/app/api/v1/bases/[baseId]/apps/answer";
import {
  baseAppDraftVersionSchema,
  baseAppParamsSchema,
} from "@/lib/api/endpoints/apps";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { publishBaseApp } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(baseAppDraftVersionSchema, request);
    const result = await publishBaseApp(auth.actor, baseId, appId, {
      version: requestedVersion(request, version),
    });
    if (result.status !== "published") return throwBaseAppRefusal(result);
    const { app, isNew, gaps } = result;
    return Response.json({ number: app.management!.published, isNew, gaps });
  },
);
