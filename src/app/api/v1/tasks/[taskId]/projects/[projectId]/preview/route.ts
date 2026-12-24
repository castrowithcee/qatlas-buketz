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
    if (preview.status !== "add" && preview.status !== "remove") {
      return refuse(preview);
    }
    const { status, newReaders, ...rest } = preview;
    return Response.json({
      change: status,
      newReaders: newReaders.map(({ roleName, ...reader }) => ({
        ...reader,
        role: roleName,
      })),
      ...rest,
    });
  },
);
