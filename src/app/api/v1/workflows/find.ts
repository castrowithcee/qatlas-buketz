import { workflowParamsSchema } from "@/lib/api/endpoints/workflows";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import { locateWorkflow } from "@/lib/workflows/lists";

/** The workflow of the path and its place, 404 for one the actor does not find. */
export async function findWorkflow(
  { auth, params }: ApiContext,
  trashed = false,
) {
  const { workflowId } = parseInput(
    workflowParamsSchema.loose(),
    params,
    "parameter",
  );
  const place = await locateWorkflow(auth.actor, workflowId, trashed);
  if (!place) throw errors.notFound();
  return { id: workflowId, place };
}
