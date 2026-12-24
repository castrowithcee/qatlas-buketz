import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { answerDownload } from "@/app/api/v1/workspaces/[workspaceId]/export/answer";
import { exportPageArchive } from "@/lib/export";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    context.params,
    "parameter",
  );
  return answerDownload(context.request, "application/zip", (options) =>
    exportPageArchive(
      context.auth.actor,
      { kind: "teamspace", teamspaceId },
      options,
    ),
  );
});
