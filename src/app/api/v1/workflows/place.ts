import {
  WORKFLOW_CORE_FIELDS,
  WORKFLOW_TRASH_FIELDS,
  workflowCreationSchema,
  workflowCursorSchema,
  workflowListQuerySchema,
  workflowTrashListQuerySchema,
} from "@/lib/api/endpoints/workflows";
import { parseBody } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import { MAX_AUTOMATIONS } from "@/lib/automations/rules";
import { errors } from "@/lib/api/errors";
import { listTrashedWorkflows, listWorkflows } from "@/lib/workflows/lists";
import {
  createWorkflow,
  publishWorkflow,
  type WorkflowPlace,
} from "@/lib/workflows/operations";
import { z } from "zod";
import { described, readDocument, shown, throwWorkflowRefusal } from "./answer";

/** What the workflows of every kind of place have in common. */

export async function listPlaceWorkflows(
  { request, auth }: ApiContext,
  place: WorkflowPlace,
): Promise<Response> {
  const { limit, cursor, fields } = parseQuery(
    workflowListQuerySchema,
    new URL(request.url),
  );
  const page = await listWorkflows(auth.actor, place, {
    limit,
    after: cursor ? decodeCursor(cursor, workflowCursorSchema) : null,
  });
  if (page.status !== "ok") return throwWorkflowRefusal(page);
  const selected = selectFields(fields, WORKFLOW_CORE_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(shown(item), selected)),
    page.next && encodeCursor(page.next),
  );
}

export async function createPlaceWorkflow(
  { request, auth }: ApiContext,
  place: WorkflowPlace,
): Promise<Response> {
  // Read apart, to name the step of what is wrong with it.
  const { document: raw, ...input } = await parseBody(
    workflowCreationSchema.extend({ document: z.unknown() }),
    request,
  );
  const document = readDocument(raw);
  const result = await createWorkflow(auth.actor, place, {
    ...(input.name !== undefined && { name: input.name }),
    document,
  });
  if (result.status === "limit_reached") {
    throw errors.conflict(
      `The place has ${MAX_AUTOMATIONS} workflows already.`,
      undefined,
      "Delete one that is no longer needed.",
    );
  }
  if (result.status !== "created") return throwWorkflowRefusal(result);
  let { workflow } = result;
  if (input.publish) {
    const published = await publishWorkflow(
      auth.actor,
      place,
      workflow.id,
      workflow.version,
    );
    // Thrown, it takes the creation back.
    if (published.status !== "published") {
      return throwWorkflowRefusal(published);
    }
    workflow = published.workflow;
  }
  return Response.json(
    {
      ...shown(workflow),
      findings: await described(result.findings, document),
    },
    { status: 201 },
  );
}

export async function listPlaceWorkflowTrash(
  { request, auth }: ApiContext,
  place: WorkflowPlace,
): Promise<Response> {
  const { limit, cursor, fields } = parseQuery(
    workflowTrashListQuerySchema,
    new URL(request.url),
  );
  const page = await listTrashedWorkflows(auth.actor, place, {
    limit,
    after: cursor ? decodeCursor(cursor, workflowCursorSchema) : null,
  });
  if (page.status !== "ok") return throwWorkflowRefusal(page);
  const selected = selectFields(fields, WORKFLOW_TRASH_FIELDS);
  return listResponse(
    request,
    page.items.map((item) => project(item, selected)),
    page.next && encodeCursor(page.next),
  );
}
