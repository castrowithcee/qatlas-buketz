import {
  taskParamsSchema,
  versionCompareQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { compareVersions } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { from, to } = parseQuery(
      versionCompareQuerySchema,
      new URL(request.url),
    );
    const result = await compareVersions(auth.actor, taskId, from, to);
    switch (result.status) {
      case "ok":
        return Response.json({
          from: result.from,
          to: result.to,
          unified: result.unified,
          blocks: result.blocks,
        });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          "The account may not see the versions of this task.",
        );
    }
  },
);
