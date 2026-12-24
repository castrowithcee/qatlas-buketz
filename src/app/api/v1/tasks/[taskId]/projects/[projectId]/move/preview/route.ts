import {
  placementParamsSchema,
  projectMovePreviewQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { previewProjectMove } from "@/lib/tasks";
import { refuseMove } from "../refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId, projectId } = parseInput(
      placementParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(
      projectMovePreviewQuerySchema,
      new URL(request.url),
    );
    const preview = await previewProjectMove(auth.actor, taskId, {
      ...query,
      from: projectId,
    });
    if (preview.status !== "ok") return refuseMove(preview);
    return Response.json({
      newReaders: preview.newReaders.map(({ roleName, ...reader }) => ({
        ...reader,
        role: roleName,
      })),
      losesAccess: preview.losesAccess,
      releasesAssignee: preview.releasesAssignee,
      personalAndTeam: preview.personalAndTeam,
      subtasks: preview.subtasks,
    });
  },
);
