import {
  WORKFLOW_VERSION_FIELDS,
  workflowVersionCursorSchema,
  workflowVersionListQuerySchema,
} from "@/lib/api/endpoints/workflows";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listWorkflowVersions } from "@/lib/workflows/lists";
import { throwWorkflowRefusal } from "../../answer";
import { findWorkflow } from "../../find";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async (context) => {
  const { request, auth } = context;
  const { limit, cursor, fields } = parseQuery(
    workflowVersionListQuerySchema,
    new URL(request.url),
  );
  const { id, place } = await findWorkflow(context);
  const page = await listWorkflowVersions(auth.actor, place, id, {
    limit,
    after: cursor ? decodeCursor(cursor, workflowVersionCursorSchema) : null,
  });
  if (page.status !== "ok") return throwWorkflowRefusal(page);
  const selected = selectFields(fields, WORKFLOW_VERSION_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(item, selected)),
    page.next && encodeCursor(page.next),
  );
});
