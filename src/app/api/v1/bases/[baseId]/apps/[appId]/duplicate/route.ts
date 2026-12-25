import { throwBaseAppRefusal } from "@/app/api/v1/bases/[baseId]/apps/answer";
import {
  baseAppDuplicationSchema,
  baseAppParamsSchema,
} from "@/lib/api/endpoints/apps";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { duplicateBaseApp } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const body = await parseBody(baseAppDuplicationSchema, request);
    const result = await duplicateBaseApp(auth.actor, baseId, appId, body);
    if (result.status !== "created") return throwBaseAppRefusal(result);
    return Response.json(result.app, { status: 201 });
  },
);
