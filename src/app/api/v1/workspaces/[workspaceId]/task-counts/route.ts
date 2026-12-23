import {
  taskGrouping,
  workspaceTaskCountQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  countWorkspaceTaskGroups,
  type WorkspaceTaskGrouping,
} from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { groupBy, ...filter } = parseQuery(
      workspaceTaskCountQuerySchema,
      new URL(request.url),
    );
    const result = await countWorkspaceTaskGroups(auth.actor, workspaceId, {
      filter,
      groupBy: taskGrouping<WorkspaceTaskGrouping>(groupBy),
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
