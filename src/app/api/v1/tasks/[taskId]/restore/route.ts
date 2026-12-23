import {
  taskParamsSchema,
  taskRestorationSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreTask } from "@/lib/tasks";
import { refuseRestoration } from "./refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { version, projectId } = await parseBody(
      taskRestorationSchema,
      request,
    );
    const result = await restoreTask(
      auth.actor,
      taskId,
      requestedVersion(request, version),
      projectId,
    );
    if (result.status === "restored") {
      return Response.json({ ...result.task, subtree: result.subtree });
    }
    if (result.status === "version_conflict") {
      throw errors.versionConflict(result.currentVersion);
    }
    return refuseRestoration(result);
  },
);
