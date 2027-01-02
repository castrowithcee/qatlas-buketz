import { apiRoute } from "@/lib/api/route";
import { restoreWorkflow } from "@/lib/workflows/operations";
import { shown, throwWorkflowRefusal } from "../../answer";
import { findWorkflow } from "../../find";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async (context) => {
  const { id, place } = await findWorkflow(context, true);
  const result = await restoreWorkflow(context.auth.actor, place, id);
  if (result.status !== "restored") return throwWorkflowRefusal(result);
  return Response.json(shown(result.workflow));
});
