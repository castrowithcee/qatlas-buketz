import {
  placementParamsSchema,
  taskRemovalQuerySchema,
  taskSharingSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { addTaskToProject, removeTaskFromProject } from "@/lib/tasks";
import { refuse } from "../refusal";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId, projectId } = parseInput(
      placementParamsSchema,
      params,
      "parameter",
    );
    const { version, scope } = await parseBody(taskSharingSchema, request);
    const result = await addTaskToProject(
      auth.actor,
      taskId,
      projectId,
      requestedVersion(request, version),
      scope,
    );
    if (result.status === "ok") {
      return Response.json({ ...result.task, subtree: result.subtree });
    }
    if (result.status === "version_conflict") {
      throw errors.versionConflict(result.currentVersion);
    }
    return refuse(result);
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId, projectId } = parseInput(
      placementParamsSchema,
      params,
      "parameter",
    );
    const { scope } = parseQuery(taskRemovalQuerySchema, new URL(request.url));
    const result = await removeTaskFromProject(
      auth.actor,
      taskId,
      projectId,
      requestedVersion(request),
      scope,
    );
    if (result.status === "removed") {
      return Response.json({ subtree: result.subtree });
    }
    if (result.status === "version_conflict") {
      throw errors.versionConflict(result.currentVersion);
    }
    return refuse(result);
  },
);
