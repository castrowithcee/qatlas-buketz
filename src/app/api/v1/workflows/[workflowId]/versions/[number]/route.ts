import {
  positionsQuerySchema,
  workflowVersionParamsSchema,
} from "@/lib/api/endpoints/workflows";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { getWorkflowVersion } from "@/lib/workflows/operations";
import { positioned, throwWorkflowRefusal } from "../../../answer";
import { findWorkflow } from "../../../find";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async (context) => {
  const { positions } = parseQuery(
    positionsQuerySchema,
    new URL(context.request.url),
  );
  const { number } = parseInput(
    workflowVersionParamsSchema,
    context.params,
    "parameter",
  );
  const { id, place } = await findWorkflow(context);
  const result = await getWorkflowVersion(
    context.auth.actor,
    place,
    id,
    number,
  );
  if (result.status !== "ok") return throwWorkflowRefusal(result);
  const { document, publishedAt, publishedBy, tokenName } = result;
  return Response.json({
    number,
    publishedAt,
    publishedBy,
    tokenName,
    document: positioned(document, positions),
  });
});
