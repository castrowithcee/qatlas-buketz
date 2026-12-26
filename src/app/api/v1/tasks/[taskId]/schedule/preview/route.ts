import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { schedulePreviewSchema } from "@/lib/api/endpoints/zeitplan";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewReschedule } from "@/lib/tasks";
import { refuseSchedule } from "../refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", idempotent: false },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const change = await parseBody(schedulePreviewSchema, request);
    const result = await previewReschedule(auth.actor, taskId, change);
    if (result.status !== "ok") return refuseSchedule(result);
    return Response.json(result.schedule);
  },
);
