import { workflowSwitchSchema } from "@/lib/api/endpoints/workflows";
import { parseBody, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { switchWorkflow } from "@/lib/workflows/operations";
import { shown, throwWorkflowRefusal } from "../../answer";
import { findWorkflow } from "../../find";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async (context) => {
  const { request, auth } = context;
  const { version, active } = await parseBody(workflowSwitchSchema, request);
  const { id, place } = await findWorkflow(context);
  const result = await switchWorkflow(
    auth.actor,
    place,
    id,
    active,
    requestedVersion(request, version),
  );
  if (result.status !== "changed") return throwWorkflowRefusal(result);
  return Response.json(shown(result.workflow));
});
