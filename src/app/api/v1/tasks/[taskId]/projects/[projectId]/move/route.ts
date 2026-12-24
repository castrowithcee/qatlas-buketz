import {
  placementParamsSchema,
  projectMoveSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { moveTaskToProject } from "@/lib/tasks";
import { refuseMove } from "./refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId, projectId } = parseInput(
      placementParamsSchema,
      params,
      "parameter",
    );
    const { version, ...body } = await parseBody(projectMoveSchema, request);
    const result = await moveTaskToProject(auth.actor, taskId, {
      ...body,
      from: projectId,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "moved":
        return Response.json({
          ...result.task,
          subtree: result.subtree,
          released: result.released,
          placement: result.placement,
          undo: result.undo,
        });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      default:
        return refuseMove(result);
    }
  },
);
