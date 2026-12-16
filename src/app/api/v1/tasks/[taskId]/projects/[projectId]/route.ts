import {
  placementParamsSchema,
  taskSharingSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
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
    const { version } = await parseBody(taskSharingSchema, request);
    const result = await addTaskToProject(
      auth.actor,
      taskId,
      projectId,
      requestedVersion(request, version),
    );
    if (result.status === "ok") return Response.json(result.task);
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
    const result = await removeTaskFromProject(
      auth.actor,
      taskId,
      projectId,
      requestedVersion(request),
    );
    if (result.status === "removed") return new Response(null, { status: 204 });
    if (result.status === "version_conflict") {
      throw errors.versionConflict(result.currentVersion);
    }
    return refuse(result);
  },
);
