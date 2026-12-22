import {
  taskCountQuerySchema,
  taskGrouping,
} from "@/lib/api/endpoints/aufgaben";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { countTaskGroups } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { groupBy, ...filter } = parseQuery(
      taskCountQuerySchema,
      new URL(request.url),
    );
    const result = await countTaskGroups(auth.actor, projectId, {
      filter,
      groupBy: taskGrouping(groupBy),
    });
    switch (result.status) {
      case "not_found":
        throw errors.notFound();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
    }
    return Response.json({ data: result.groups });
  },
);
