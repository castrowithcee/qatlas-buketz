import {
  placementParamsSchema,
  sharingPreviewQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { previewSharing } from "@/lib/tasks";
import { refuse } from "../../refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId, projectId } = parseInput(
      placementParamsSchema,
      params,
      "parameter",
    );
    const input = parseQuery(sharingPreviewQuerySchema, new URL(request.url));
    const preview = await previewSharing(auth.actor, taskId, projectId, input);
    switch (preview.status) {
      case "add":
        return Response.json({
          change: "add",
          newReaders: preview.newReaders.map(({ roleName, ...reader }) => ({
            ...reader,
            role: roleName,
          })),
          subtasks: preview.subtasks,
        });
      case "remove":
        return Response.json({
          change: "remove",
          releasesAssignee: preview.releasesAssignee,
          subtasks: preview.subtasks,
        });
      default:
        return refuse(preview);
    }
  },
);
