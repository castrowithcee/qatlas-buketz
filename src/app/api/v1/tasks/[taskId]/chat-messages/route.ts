import { chatBacklinksResponse } from "@/app/api/v1/chat-backlinks";
import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    return chatBacklinksResponse(request, auth.actor, "task", taskId);
  },
);
