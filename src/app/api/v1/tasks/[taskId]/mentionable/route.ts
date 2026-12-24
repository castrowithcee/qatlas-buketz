import { mentionableResponse } from "@/app/api/v1/mentionable";
import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const { taskId } = parseInput(taskParamsSchema, params, "parameter");
  return mentionableResponse(request, auth.actor, { kind: "task", id: taskId });
});
