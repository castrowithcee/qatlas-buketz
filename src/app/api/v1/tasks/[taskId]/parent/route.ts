import {
  parentChangeSchema,
  taskParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { setTaskParent } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { parent, version } = await parseBody(parentChangeSchema, request);
    const result = await setTaskParent(
      auth.actor,
      taskId,
      parent,
      requestedVersion(request, version),
    );
    switch (result.status) {
      case "changed":
        return Response.json(result.task);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit this task.");
      case "parent_not_found":
        throw errors.notFound("There is no such parent task.");
      case "parent_forbidden":
        throw errors.forbidden("The account may not edit the parent task.");
      case "other_workspace":
        throw errors.invalidRequest(
          "Both tasks must belong to the same workspace.",
          "parent",
        );
      case "cycle":
        throw errors.conflict(
          "The task would be below itself, directly or through other tasks.",
          "parent",
          "Move the parent out of this task first, or choose another one.",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
