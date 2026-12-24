import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { scheduleSchema } from "@/lib/api/endpoints/zeitplan";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { rescheduleTask } from "@/lib/tasks";
import { refuseSchedule } from "./refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { version, ...body } = await parseBody(scheduleSchema, request);
    const result = await rescheduleTask(auth.actor, taskId, {
      ...body,
      version: requestedVersion(request, version),
    });
    if (result.status !== "ok") return refuseSchedule(result);
    return Response.json(result.schedule);
  },
);
