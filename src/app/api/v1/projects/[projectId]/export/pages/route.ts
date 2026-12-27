import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { exportProjectPages } from "@/lib/export";
import { downloadResponse } from "../download";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const download = await exportProjectPages(auth.actor, projectId);
    if (!download) throw errors.notFound();
    return downloadResponse(request, "application/zip", download, auth.actor, {
      of: "project_pages",
      id: projectId,
    });
  },
);
