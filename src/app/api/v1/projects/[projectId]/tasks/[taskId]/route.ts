import {
  placementChangeSchema,
  placementParamsSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getPlacement, moveTask } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { projectId, taskId } = parseInput(
    placementParamsSchema,
    params,
    "parameter",
  );
  const placement = await getPlacement(auth.actor, projectId, taskId);
  if (!placement) throw errors.notFound();
  return Response.json(placement);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId, taskId } = parseInput(
      placementParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      placementChangeSchema,
      request,
    );
    const result = await moveTask(auth.actor, projectId, taskId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "moved":
        return Response.json(result.placement);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
      case "invalid_section":
        throw errors.invalidRequest(
          "Not a section of this project.",
          "section",
        );
      case "invalid_after":
        throw errors.invalidRequest(
          "Not another task in the same section of this project.",
          "after",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
