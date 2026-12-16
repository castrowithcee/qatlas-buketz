import { dependencyParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  addDependency,
  removeDependency,
  type ChangeDependencyResult,
} from "@/lib/tasks";

export const dynamic = "force-dynamic";

function answer(result: ChangeDependencyResult): Response {
  switch (result.status) {
    case "ok":
      return Response.json(result.dependencies);
    case "not_found":
      throw errors.notFound();
    case "blocker_not_found":
      throw errors.notFound("There is no such blocking task.");
    case "forbidden":
      throw errors.forbidden("The account may not edit this task.");
    case "other_workspace":
      throw errors.invalidRequest(
        "Both tasks must belong to the same workspace.",
        "blockerId",
      );
    case "cycle":
      throw errors.conflict(
        "The task would wait for itself, directly or through other tasks.",
        "blockerId",
        "Remove a dependency on the way back first, or leave this one out.",
      );
  }
}

export const PUT = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { taskId, blockerId } = parseInput(
    dependencyParamsSchema,
    params,
    "parameter",
  );
  return answer(await addDependency(auth.actor, taskId, blockerId));
});

export const DELETE = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { taskId, blockerId } = parseInput(
    dependencyParamsSchema,
    params,
    "parameter",
  );
  return answer(await removeDependency(auth.actor, taskId, blockerId));
});
