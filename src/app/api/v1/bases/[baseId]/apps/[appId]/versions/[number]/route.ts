import { throwUnread } from "@/app/api/v1/bases/[baseId]/apps/answer";
import { baseAppVersionParamsSchema } from "@/lib/api/endpoints/apps";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getBaseAppVersion } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, appId, number } = parseInput(
    baseAppVersionParamsSchema,
    params,
    "parameter",
  );
  const result = await getBaseAppVersion(auth.actor, baseId, appId, number);
  if (result.status !== "ok") return throwUnread(result.status);
  return Response.json(result.version);
});
