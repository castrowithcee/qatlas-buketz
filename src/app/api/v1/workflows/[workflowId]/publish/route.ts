import { workflowPublicationSchema } from "@/lib/api/endpoints/workflows";
import { parseBody, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { publishWorkflow } from "@/lib/workflows/operations";
import { shown, throwWorkflowRefusal } from "../../answer";
import { findWorkflow } from "../../find";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async (context) => {
  const { request, auth } = context;
  const { version } = await parseBody(workflowPublicationSchema, request);
  const { id, place } = await findWorkflow(context);
  const result = await publishWorkflow(
    auth.actor,
    place,
    id,
    requestedVersion(request, version),
  );
  if (result.status !== "published") return throwWorkflowRefusal(result);
  return Response.json(shown(result.workflow));
});
