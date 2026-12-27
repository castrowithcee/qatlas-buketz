import { downloadResponse } from "@/app/api/v1/projects/[projectId]/export/download";
import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { exportTeamspacePages } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { teamspaceId } = parseInput(
      teamspaceParamsSchema,
      params,
      "parameter",
    );
    const download = await exportTeamspacePages(auth.actor, teamspaceId);
    if (!download) throw errors.notFound();
    return downloadResponse(request, "application/zip", download, auth.actor, {
      of: "teamspace_pages",
      id: teamspaceId,
    });
  },
);
