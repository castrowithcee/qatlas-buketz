import {
  taskParamsSchema,
  taskRestorationSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreTask } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { version } = await parseBody(taskRestorationSchema, request);
    const result = await restoreTask(
      auth.actor,
      taskId,
      requestedVersion(request, version),
    );
    switch (result.status) {
      case "restored":
        return Response.json(result.task);
      case "not_found":
        throw errors.notFound("The task is not in the trash.");
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
