import {
  taskChangeSchema,
  taskParamsSchema,
  taskQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  TASK_FIELDS,
  changeTask,
  deleteTask,
  getTask,
  type TaskField,
} from "@/lib/tasks";
import { refuseIncomplete } from "../incomplete-refusal";
import { refuseDeletion } from "./deletion-refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { fields } = parseQuery(taskQuerySchema, new URL(request.url));
    const task = await getTask(
      auth.actor,
      taskId,
      selectFields(fields, TASK_FIELDS) as TaskField[],
    );
    if (!task) throw errors.notFound();
    return Response.json(task);
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { version, ...change } = await parseBody(taskChangeSchema, request);
    const result = await changeTask(auth.actor, taskId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.task);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit this task.");
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "incomplete":
        return refuseIncomplete(result);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const result = await deleteTask(
      auth.actor,
      taskId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "deleted":
        return Response.json({ ...result.task, subtree: result.subtree });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return refuseDeletion(result);
    }
  },
);
