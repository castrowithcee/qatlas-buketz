import {
  positionsQuerySchema,
  workflowChangeBodySchema,
} from "@/lib/api/endpoints/workflows";
import { parseBody, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  changeWorkflow,
  deleteWorkflow,
  getWorkflow,
} from "@/lib/workflows/operations";
import {
  described,
  positioned,
  readDocument,
  shown,
  throwWorkflowRefusal,
} from "../answer";
import { findWorkflow } from "../find";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async (context) => {
  const { positions } = parseQuery(
    positionsQuerySchema,
    new URL(context.request.url),
  );
  const { id, place } = await findWorkflow(context);
  const result = await getWorkflow(context.auth.actor, place, id);
  if (result.status !== "ok") return throwWorkflowRefusal(result);
  return Response.json({
    ...shown(result.workflow),
    document: positioned(result.document, positions),
    findings: await described(result.findings, result.document),
  });
});

export const PATCH = apiRoute({ access: "any" }, async (context) => {
  const { request, auth } = context;
  const {
    version,
    name,
    document: raw,
  } = await parseBody(workflowChangeBodySchema, request);
  const document = raw === undefined ? undefined : readDocument(raw);
  const { id, place } = await findWorkflow(context);
  const result = await changeWorkflow(auth.actor, place, id, {
    ...(name !== undefined && { name }),
    ...(document && { document }),
    version: requestedVersion(request, version),
  });
  if (result.status !== "changed") return throwWorkflowRefusal(result);
  return Response.json({
    ...shown(result.workflow),
    findings: await described(result.findings, result.document),
  });
});

export const DELETE = apiRoute({ access: "any" }, async (context) => {
  const version = requestedVersion(context.request);
  const { id, place } = await findWorkflow(context);
  const result = await deleteWorkflow(context.auth.actor, place, id, version);
  if (result.status !== "deleted") return throwWorkflowRefusal(result);
  return new Response(null, { status: 204 });
});
