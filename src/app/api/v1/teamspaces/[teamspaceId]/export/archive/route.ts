import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { answerDownload } from "@/app/api/v1/workspaces/[workspaceId]/export/answer";
import { exportPageArchive } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, ({ request, auth, params }) => {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    params,
    "parameter",
  );
  const exported = { of: "teamspace_archive", id: teamspaceId } as const;
  return answerDownload(
    request,
    "application/zip",
    auth.actor,
    exported,
    (options) =>
      exportPageArchive(
        auth.actor,
        { kind: "teamspace", teamspaceId },
        options,
      ),
  );
});
