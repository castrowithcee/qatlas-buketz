import { placementParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { previewSharing } from "@/lib/tasks";
import { refuse } from "../../refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { taskId, projectId } = parseInput(
    placementParamsSchema,
    params,
    "parameter",
  );
  const preview = await previewSharing(auth.actor, taskId, projectId);
  switch (preview.status) {
    case "add":
      return Response.json({
        change: "add",
        newReaders: preview.newReaders.map(({ roleName, ...reader }) => ({
          ...reader,
          role: roleName,
        })),
      });
    case "remove":
      return Response.json({
        change: "remove",
        releasesAssignee: preview.releasesAssignee,
      });
    default:
      return refuse(preview);
  }
});
