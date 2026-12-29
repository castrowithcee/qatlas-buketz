import { claimTask, extendClaim, releaseClaim } from "@/lib/agent-work";
import { claimDurationSchema } from "@/lib/api/endpoints/agentenarbeit";
import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { ApiError, errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

function refuse(status: "not_found" | "forbidden" | "not_claimed"): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not change this claim.");
    case "not_claimed":
      throw errors.notFound("The task has no active claim.");
  }
}

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { minutes } = await parseBody(claimDurationSchema, request);
    const result = await claimTask(auth.actor, taskId, minutes);
    switch (result.status) {
      case "claimed":
        return Response.json(result.claim, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit this task.");
      case "other_agent":
        throw new ApiError({
          status: 409,
          code: "other_agent",
          message: "Another agent is to do this task.",
          next: "Take another task. Only a person may replace or remove the agent of this one, which its field agent names.",
        });
      case "task_claimed":
        throw new ApiError({
          status: 409,
          code: "task_claimed",
          message: result.claim
            ? `The task is claimed until ${result.claim.expiresAt}.`
            : "The task was claimed by somebody else.",
          next: "Take another task, or retry with a new Idempotency-Key once the claim has ended. The field claim of the task names the claimant.",
        });
    }
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { minutes } = await parseBody(claimDurationSchema, request);
    const result = await extendClaim(auth.actor, taskId, minutes);
    return result.status === "extended"
      ? Response.json(result.claim)
      : refuse(result.status);
  },
);

export const DELETE = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { taskId } = parseInput(taskParamsSchema, params, "parameter");
  const result = await releaseClaim(auth.actor, taskId);
  return result.status === "released"
    ? new Response(null, { status: 204 })
    : refuse(result.status);
});
