import { taskExportQuerySchema } from "@/lib/api/endpoints/uebernahme";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { exportTasks } from "@/lib/export";
import { downloadResponse } from "../download";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { delimiter } = parseQuery(
      taskExportQuerySchema,
      new URL(request.url),
    );
    const download = await exportTasks(auth.actor, projectId, delimiter);
    if (!download) throw errors.notFound();
    return downloadResponse(
      request,
      "text/csv; charset=utf-8",
      download,
      auth.actor,
      { of: "project_tasks", id: projectId },
    );
  },
);
