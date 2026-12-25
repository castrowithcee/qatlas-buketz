import { appPageButtonRunParamsSchema } from "@/lib/api/endpoints/app-entries";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getAppButtonRun } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { runId, ...place } = parseInput(
    appPageButtonRunParamsSchema,
    params,
    "parameter",
  );
  const run = await getAppButtonRun(auth.actor, place, null, runId);
  if (!run) throw errors.notFound();
  return Response.json(run);
});
