import {
  versionParamsSchema,
  versionRestorationSchema,
} from "@/lib/api/endpoints/aufgaben";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { restoreVersion } from "@/lib/tasks";
import { refuseIncomplete } from "../../../../incomplete-refusal";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId, number } = parseInput(
      versionParamsSchema,
      params,
      "parameter",
    );
    const { version } = await parseBody(versionRestorationSchema, request);
    const result = await restoreVersion(
      auth.actor,
      taskId,
      number,
      requestedVersion(request, version),
    );
    switch (result.status) {
      case "changed":
        return Response.json(result.task);
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden(
          "The account may not restore versions of this task.",
        );
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
      case "incomplete":
        return refuseIncomplete(result);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
