import {
  taskParamsSchema,
  taskRestorationPreviewQuerySchema,
} from "@/lib/api/endpoints/aufgaben";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { previewTaskRestoration } from "@/lib/tasks";
import { refuseRestoration } from "../refusal";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { projectId } = parseQuery(
      taskRestorationPreviewQuerySchema,
      new URL(request.url),
    );
    const preview = await previewTaskRestoration(auth.actor, taskId, projectId);
    if (preview.status !== "ok") return refuseRestoration(preview);
    return Response.json({
      subtasks: preview.subtasks,
      newReaders: preview.newReaders.map(({ roleName, ...reader }) => ({
        ...reader,
        role: roleName,
      })),
      releasesAssignee: preview.releasesAssignee,
    });
  },
);
