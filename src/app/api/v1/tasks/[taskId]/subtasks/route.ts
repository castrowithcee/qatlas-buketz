import {
  taskCreationSchema,
  taskParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { createSubtask } from "@/lib/tasks";
import { refuseIncomplete } from "../../incomplete-refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const body = await parseBody(taskCreationSchema, request);
    const result = await createSubtask(auth.actor, taskId, body);
    switch (result.status) {
      case "created":
        return Response.json(result.task, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit this task.");
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "incomplete":
        return refuseIncomplete(result);
    }
  },
);
