import { buttonRunParamsSchema } from "@/lib/api/endpoints/base-buttons";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getButtonRun } from "@/lib/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { runId, ...button } = parseInput(
    buttonRunParamsSchema,
    params,
    "parameter",
  );
  const run = await getButtonRun(auth.actor, button, runId);
  if (!run) throw errors.notFound();
  return Response.json(run);
});
